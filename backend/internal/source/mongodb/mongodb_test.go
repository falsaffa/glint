package mongodb

import (
	"context"
	"errors"
	"fmt"
	"io"
	"os"
	"strings"
	"testing"
	"time"

	"go.mongodb.org/mongo-driver/v2/bson"
	"go.mongodb.org/mongo-driver/v2/mongo/options"

	"github.com/falsaffa/glint/backend/internal/source"
	"github.com/falsaffa/glint/backend/internal/testdb"
)

func configFor(m *testdb.Mongo, user string) Config {
	return Config{
		Address: m.Address, Username: user, Password: testdb.MongoPassword, Database: m.Database, AuthDatabase: m.Database,
		TLS: TLSOff, ReadFrom: ReadSecondary, MaxQueries: 4,
	}
}

func each(t *testing.T, test func(t *testing.T, m *testdb.Mongo)) {
	for _, m := range testdb.NewMongos(t) {
		t.Run(m.Version, func(t *testing.T) { test(t, m) })
	}
}

func TestAReaderConnects(t *testing.T) {
	each(t, func(t *testing.T, m *testdb.Mongo) {
		ctx := context.Background()
		if _, err := m.DB().Collection("orders").InsertOne(ctx, bson.D{{Key: "total", Value: 10}}); err != nil {
			t.Fatal(err)
		}
		report, err := configFor(m, m.User("read")).Test(ctx)
		if err != nil || report.CanWrite || report.SeesNothing {
			t.Errorf("a reader: %+v, %v", report, err)
		}
		report, err = configFor(m, m.User("readWrite")).Test(ctx)
		if err != nil || !report.CanWrite {
			t.Errorf("a writer is warned about: %+v, %v", report, err)
		}
	})
}

func TestAnEmptyDatabaseIsWarnedAbout(t *testing.T) {
	each(t, func(t *testing.T, m *testdb.Mongo) {
		cfg := configFor(m, m.User("read"))
		// MongoDB doesn't say whether a database exists, so a misspelled one looks empty.
		report, err := cfg.Test(context.Background())
		if err != nil || !report.SeesNothing {
			t.Errorf("empty: %+v, %v", report, err)
		}
	})
}

func TestConnectingFailsWithReasons(t *testing.T) {
	each(t, func(t *testing.T, m *testdb.Mongo) {
		user := m.User("read")
		for _, c := range []struct {
			name   string
			change func(*Config)
			want   string
		}{
			{"a wrong password", func(c *Config) { c.Password = "wrong" }, "The username or password is wrong"},
			{"the wrong sign-in database", func(c *Config) { c.AuthDatabase = "admin" }, "The username or password is wrong"},
			{"nothing there", func(c *Config) { c.Address = "127.0.0.1:1" }, "Can't reach 127.0.0.1:1"},
			{"an address that isn't one", func(c *Config) { c.Address = "db.example.com:27017/shop" }, "isn't a host and port"},
			{"TLS to a server without it", func(c *Config) { c.TLS = TLSRequire }, "TLS failed"},
			{"an SRV address without checking certificates", func(c *Config) {
				c.Address, c.TLS = "mongodb+srv://cluster0.example.invalid", TLSRequire
			}, "Choose Verify for TLS"},
		} {
			cfg := configFor(m, user)
			c.change(&cfg)
			_, err := cfg.Test(context.Background())
			var connectErr *source.ConnectError
			if !errors.As(err, &connectErr) || !strings.Contains(err.Error(), c.want) {
				t.Errorf("%s: got %v, want %q", c.name, err, c.want)
			}
			if err != nil && strings.Contains(err.Error(), testdb.MongoPassword) {
				t.Errorf("%s: the message has the password: %v", c.name, err)
			}
		}
	})
}

func TestCheckAddress(t *testing.T) {
	for address, ok := range map[string]bool{
		"mongodb+srv://cluster0.abcd.mongodb.net": true,
		"db.example.com": true,
		"db1.example.com:27017,db2.example.com:27018": true,
		"10.0.0.5:27017": true,
		"mongodb+srv://cluster0.abcd.mongodb.net/shop": false,
		"mongodb+srv://user:pw@cluster0.mongodb.net":   false,
		"mongodb://db.example.com:27017":               false,
		"db.example.com:99999":                         false,
		"db.example.com:27017?tls=false":               false,
		"":                                             false,
	} {
		if err := CheckAddress(address); (err == nil) != ok {
			t.Errorf("%q: %v", address, err)
		}
	}
}

// TestSchemaComesFromDocuments fills a collection whose fields vary, and checks
// what a sync keeps of it: names, types, and how often they're seen, never a value.
func TestSchemaComesFromDocuments(t *testing.T) {
	each(t, func(t *testing.T, m *testdb.Mongo) {
		ctx := context.Background()
		var docs []any
		for i := range 100 {
			byCustomer := bson.D{}
			for c := range 60 {
				byCustomer = append(byCustomer, bson.E{Key: fmt.Sprintf("cust-%d-%d", i, c), Value: c})
			}
			doc := bson.D{
				{Key: "status", Value: "paid-secret-value"},
				{Key: "created_at", Value: time.Date(2026, 1, 1, 0, 0, 0, 0, time.UTC)},
				{Key: "address", Value: bson.D{{Key: "city", Value: "Riyadh"}}},
				{Key: "items", Value: bson.A{bson.D{{Key: "price", Value: 9.5}}}},
				{Key: "by_customer", Value: byCustomer},
			}
			if i < 97 {
				doc = append(doc, bson.E{Key: "total", Value: int32(i)})
			} else {
				doc = append(doc, bson.E{Key: "total", Value: "unknown"})
			}
			if i%2 == 0 {
				doc = append(doc, bson.E{Key: "coupon", Value: "HALF"})
			}
			docs = append(docs, doc)
		}
		db := m.DB()
		if _, err := db.Collection("orders").InsertMany(ctx, docs); err != nil {
			t.Fatal(err)
		}
		if err := db.CreateView(ctx, "paid_orders", "orders", bson.A{bson.D{{Key: "$match", Value: bson.D{{Key: "status", Value: "paid"}}}}}); err != nil {
			t.Fatal(err)
		}
		if err := db.CreateCollection(ctx, "readings", options.CreateCollection().SetTimeSeriesOptions(options.TimeSeries().SetTimeField("at"))); err != nil {
			t.Fatal(err)
		}
		validator := bson.D{{Key: "$jsonSchema", Value: bson.D{
			{Key: "required", Value: bson.A{"name"}},
			{Key: "properties", Value: bson.D{
				{Key: "name", Value: bson.D{{Key: "bsonType", Value: "string"}}},
				{Key: "tags", Value: bson.D{{Key: "bsonType", Value: "array"}, {Key: "items", Value: bson.D{
					{Key: "properties", Value: bson.D{{Key: "label", Value: bson.D{{Key: "bsonType", Value: bson.A{"string", "null"}}}}}},
				}}}},
			}},
		}}}
		if err := db.CreateCollection(ctx, "products", options.CreateCollection().SetValidator(validator)); err != nil {
			t.Fatal(err)
		}

		schema, err := configFor(m, m.User("read")).ReadSchema(ctx)
		if err != nil {
			t.Fatal(err)
		}
		kinds := map[string]string{}
		columns := map[string]map[string]source.Column{}
		for _, table := range schema.Tables {
			kinds[table.Name] = table.Kind
			columns[table.Name] = map[string]source.Column{}
			for _, c := range table.Columns {
				columns[table.Name][c.Name] = c
				if strings.Contains(c.Name, "secret") || strings.Contains(c.Type, "secret") || strings.Contains(c.Name, "Riyadh") {
					t.Errorf("a value was kept: %+v", c)
				}
			}
		}
		want := map[string]string{"orders": "collection", "paid_orders": "view", "readings": "time_series", "products": "collection"}
		for name, kind := range want {
			if kinds[name] != kind {
				t.Errorf("%s is %q, want %q", name, kinds[name], kind)
			}
		}
		if len(kinds) != len(want) {
			t.Errorf("tables: %v", kinds)
		}

		orders := columns["orders"]
		check := func(name, typ string, seen float64, nullable bool, comment string) {
			t.Helper()
			c, ok := orders[name]
			switch {
			case !ok:
				t.Errorf("no %s in %v", name, orders)
			case c.Type != typ || c.Seen == nil || *c.Seen != seen || c.Nullable != nullable || c.Comment != comment:
				t.Errorf("%s: %+v, seen %v", name, c, c.Seen)
			}
		}
		check("_id", "objectId", 1, false, "")
		check("total", "int 97%, string 3%", 1, false, "")
		check("coupon", "string", 0.5, true, "")
		check("created_at", "date", 1, false, "")
		check("address", "object", 1, false, "")
		check("address.city", "string", 1, false, "")
		check("items", "array", 1, false, "")
		check("items.price", "double", 1, false, inArray)
		// Its keys are data, so there's only the object.
		check("by_customer", "object", 1, false, "")
		for name := range orders {
			if strings.HasPrefix(name, "by_customer.") {
				t.Errorf("a key that's data was kept: %s", name)
			}
		}
		if id := orders["_id"]; id.PrimaryKeyPosition == nil || id.Position != 1 {
			t.Errorf("_id isn't first, as the key: %+v", id)
		}

		products := columns["products"]
		if c := products["name"]; c.Type != "string" || c.Nullable || c.Seen != nil {
			t.Errorf("from the validator, name: %+v", c)
		}
		if c := products["tags.label"]; c.Type != "string, null" || !c.Nullable || c.Comment != inArray {
			t.Errorf("from the validator, tags.label: %+v", c)
		}
	})
}

// Without maxTimeMS, the server would keep sampling a large collection after
// Glint stops waiting for it. The profiler keeps each command as it arrived.
func TestSamplingStopsOnTheServerToo(t *testing.T) {
	each(t, func(t *testing.T, m *testdb.Mongo) {
		ctx := context.Background()
		db := m.DB()
		if _, err := db.Collection("orders").InsertOne(ctx, bson.D{{Key: "total", Value: 10}}); err != nil {
			t.Fatal(err)
		}
		if err := db.RunCommand(ctx, bson.D{{Key: "profile", Value: 2}}).Err(); err != nil {
			t.Fatal(err)
		}
		if _, err := configFor(m, m.User("read")).ReadSchema(ctx); err != nil {
			t.Fatal(err)
		}
		var sampled struct {
			Command struct {
				MaxTimeMS int64 `bson:"maxTimeMS"`
			} `bson:"command"`
		}
		err := db.Collection("system.profile").FindOne(ctx, bson.D{{Key: "command.comment", Value: "glint: describe the collection"}}).Decode(&sampled)
		if err != nil {
			t.Fatal(err)
		}
		if ms := sampled.Command.MaxTimeMS; ms <= 0 || ms > sampleTime.Milliseconds() {
			t.Errorf("sampling had maxTimeMS %d", ms)
		}
	})
}

func TestTheDriverNeverLogs(t *testing.T) {
	var configs []Config
	for _, m := range testdb.NewMongos(t) {
		configs = append(configs, configFor(m, m.User("read")))
	}
	// Glint's environment could ask the driver to log commands, which carry pipelines and values.
	t.Setenv("MONGODB_LOG_ALL", "debug")
	t.Setenv("MONGODB_LOG_PATH", "stderr")
	stderr := os.Stderr
	read, write, err := os.Pipe()
	if err != nil {
		t.Fatal(err)
	}
	os.Stderr = write
	for _, cfg := range configs {
		if _, err := cfg.Test(context.Background()); err != nil {
			t.Error(err)
		}
		if _, err := cfg.ReadSchema(context.Background()); err != nil {
			t.Error(err)
		}
		Forget(cfg)
	}
	os.Stderr = stderr
	write.Close()
	if out, _ := io.ReadAll(read); len(out) > 0 {
		t.Errorf("the driver logged: %.300s", out)
	}
}

func TestAClientIsKeptForTheSameSettings(t *testing.T) {
	m := testdb.NewMongos(t)[1]
	cfg := configFor(m, m.User("read"))
	first, release, err := cfg.use()
	if err != nil {
		t.Fatal(err)
	}
	release()
	second, release, err := cfg.use()
	if err != nil {
		t.Fatal(err)
	}
	release()
	if first != second {
		t.Error("the same settings made a second client")
	}
	Forget(cfg)
	third, release, err := cfg.use()
	if err != nil {
		t.Fatal(err)
	}
	defer release()
	defer Forget(cfg)
	if third == first {
		t.Error("a forgotten client was kept")
	}
}
