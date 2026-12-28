// Package mongodb reads customers' MongoDB databases for package source.
//
// Unlike Postgres, a client is kept for each connection's settings: a MongoDB
// client finds the servers and keeps a pool, and nothing one query sets reaches
// the next. Commands carry pipelines and values, so the driver never logs.
package mongodb

import (
	"context"
	"crypto/tls"
	"errors"
	"fmt"
	"net"
	"strconv"
	"strings"
	"time"

	"go.mongodb.org/mongo-driver/v2/bson"
	"go.mongodb.org/mongo-driver/v2/mongo"
	"go.mongodb.org/mongo-driver/v2/mongo/options"
	"go.mongodb.org/mongo-driver/v2/mongo/readpref"

	"github.com/falsaffa/glint/backend/internal/source"
)

const (
	connectTimeout = 10 * time.Second
	// oldestMajor and oldestMinor are the oldest version Glint supports, for $dateTrunc.
	oldestMajor, oldestMinor = 5, 0
	// srvScheme starts an address that DNS turns into servers, as on Atlas.
	srvScheme = "mongodb+srv://"
)

// TLS is how Glint uses TLS with a MongoDB server.
type TLS string

const (
	// TLSVerify checks the server's certificate. It's the only one for an SRV address.
	TLSVerify TLS = "verify"
	// TLSRequire uses TLS without checking who the server is.
	TLSRequire TLS = "require"
	TLSOff     TLS = "off"
)

// ReadFrom is which member of a replica set Glint reads from.
type ReadFrom string

const (
	// ReadSecondary reads from a secondary when there is one, and the primary otherwise.
	ReadSecondary ReadFrom = "secondary_preferred"
	ReadPrimary   ReadFrom = "primary"
)

// Config says how to reach a MongoDB database. It is a source.Database.
type Config struct {
	// Address is an SRV address, such as mongodb+srv://cluster0.abcd.mongodb.net,
	// or one or more host:port, separated by commas.
	Address  string
	Username string
	Password string
	// Database is the one database the connection reads.
	Database string
	// AuthDatabase is where the user is defined.
	AuthDatabase string
	TLS          TLS
	ReadFrom     ReadFrom
	// ReplicaSet is the replica set's name, if the address doesn't say.
	ReplicaSet string
	// MaxQueries is how many queries Glint runs at once, and so how many
	// connections a client keeps. Whoever calls Query sees to the first.
	MaxQueries int
}

// IsSRV reports whether the address is looked up in DNS.
func (cfg Config) IsSRV() bool { return strings.HasPrefix(cfg.Address, srvScheme) }

// CheckAddress returns an error written for the user if address can't be one:
// an SRV address with only a host name, or host:port pairs separated by commas.
// It never connects.
func CheckAddress(address string) error {
	if rest, ok := strings.CutPrefix(address, srvScheme); ok {
		if !validHost(rest) {
			return source.NewConnectError("Write an SRV address as mongodb+srv:// and a host name only, such as mongodb+srv://cluster0.abcd.mongodb.net.", nil)
		}
		return nil
	}
	if strings.Contains(address, "://") {
		return source.NewConnectError("Write the address as mongodb+srv:// and a host name, or as host:port, such as db.example.com:27017.", nil)
	}
	for each := range strings.SplitSeq(address, ",") {
		host, port, err := net.SplitHostPort(strings.TrimSpace(each))
		if err != nil {
			host, port = strings.TrimSpace(each), "27017"
		}
		n, err := strconv.Atoi(port)
		if !validHost(host) || err != nil || n < 1 || n > 65535 {
			return source.NewConnectError(fmt.Sprintf("“%s” isn't a host and port, such as db.example.com:27017.", strings.TrimSpace(each)), nil)
		}
	}
	return nil
}

func validHost(host string) bool {
	return host != "" && len(host) <= 253 && !strings.ContainsAny(host, "/@?#:,; \t\r\n[]")
}

// hosts are the host:port pairs of an address that isn't an SRV one.
func (cfg Config) hosts() []string {
	var out []string
	for each := range strings.SplitSeq(cfg.Address, ",") {
		each = strings.TrimSpace(each)
		if _, _, err := net.SplitHostPort(each); err != nil {
			each = net.JoinHostPort(each, "27017")
		}
		out = append(out, each)
	}
	return out
}

// options builds the client's options from cfg alone. Nothing comes from Glint's
// environment: not the driver's logging variables, nor options in a URI.
func (cfg Config) options() (*options.ClientOptions, error) {
	if err := CheckAddress(cfg.Address); err != nil {
		return nil, source.NewConnectError(err.Error(), nil)
	}
	opts := options.Client()
	if cfg.IsSRV() {
		if cfg.TLS != TLSVerify {
			return nil, source.NewConnectError("An SRV address always uses TLS that checks the server's certificate. Choose Verify for TLS.", nil)
		}
		// Only the host name: DNS adds the servers, and at most authSource and replicaSet.
		opts.ApplyURI(srvScheme + strings.TrimPrefix(cfg.Address, srvScheme) + "/")
		if err := opts.Validate(); err != nil {
			return nil, source.NewConnectError("These connection details aren't valid.", nil)
		}
	} else {
		opts.SetHosts(cfg.hosts())
	}
	opts.SetAuth(options.Credential{
		// Empty lets the server choose SCRAM-SHA-256 or SCRAM-SHA-1. Other ways of
		// signing in take credentials from Glint's own machine.
		AuthMechanism: "",
		AuthSource:    cfg.AuthDatabase,
		Username:      cfg.Username,
		Password:      cfg.Password,
		PasswordSet:   true,
	})
	switch cfg.TLS {
	case TLSVerify:
		opts.SetTLSConfig(&tls.Config{MinVersion: tls.VersionTLS12})
	case TLSRequire:
		// What Require means, as in Postgres's sslmode=require. The form says so.
		opts.SetTLSConfig(&tls.Config{MinVersion: tls.VersionTLS12, InsecureSkipVerify: true})
	case TLSOff:
	default:
		return nil, source.NewConnectError("Choose how to use TLS.", nil)
	}
	read := cfg.readPreference()
	if read == nil {
		return nil, source.NewConnectError("Choose which server to read from.", nil)
	}
	opts.SetReadPreference(read)
	if cfg.ReplicaSet != "" {
		opts.SetReplicaSet(cfg.ReplicaSet)
	}
	opts.SetAppName("glint").
		SetConnectTimeout(connectTimeout).
		SetServerSelectionTimeout(connectTimeout).
		SetMaxPoolSize(uint64(max(cfg.MaxQueries, 1))).
		SetMinPoolSize(0).
		SetRetryReads(false).
		SetLoggerOptions(silent())
	return opts, nil
}

// readPreference is the servers that Read from allows, or nil for none.
func (cfg Config) readPreference() *readpref.ReadPref {
	switch cfg.ReadFrom {
	case ReadSecondary:
		return readpref.SecondaryPreferred()
	case ReadPrimary:
		return readpref.Primary()
	}
	return nil
}

// silent turns off every part of the driver's logging, which the environment
// could otherwise turn on, and sends anything left nowhere.
func silent() *options.LoggerOptions {
	opts := options.Logger().SetSink(nowhere{})
	for _, c := range []options.LogComponent{
		options.LogComponentCommand, options.LogComponentTopology,
		options.LogComponentServerSelection, options.LogComponentConnection,
	} {
		opts.SetComponentLevel(c, options.LogLevel(0))
	}
	return opts
}

type nowhere struct{}

func (nowhere) Info(int, string, ...any)    {}
func (nowhere) Error(error, string, ...any) {}

// connect makes a new client, which connects when it's first used.
func connect(cfg Config) (*mongo.Client, error) {
	opts, err := cfg.options()
	if err != nil {
		return nil, err
	}
	client, err := mongo.Connect(opts)
	if err != nil {
		return nil, explain(cfg, err)
	}
	return client, nil
}

func disconnect(client *mongo.Client) {
	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	_ = client.Disconnect(ctx)
}

// Test connects with a client of its own, since the settings may not be saved,
// and checks that Glint supports the server. It reports whether the user can
// change data, and whether there's nothing for it to read.
func (cfg Config) Test(ctx context.Context) (report source.Report, err error) {
	ctx, cancel := context.WithTimeout(ctx, 3*connectTimeout)
	defer cancel()
	client, err := connect(cfg)
	if err != nil {
		return report, err
	}
	defer disconnect(client)

	// The first command connects and signs in.
	if err := client.Database("admin").RunCommand(ctx, bson.D{{Key: "hello", Value: 1}}).Err(); err != nil {
		return report, explain(cfg, err)
	}
	if err := checkServer(ctx, cfg, client); err != nil {
		return report, err
	}
	report.CanWrite, err = canWrite(ctx, cfg, client)
	if err != nil {
		return report, explain(cfg, err)
	}
	names, err := client.Database(cfg.Database).ListCollectionNames(ctx, bson.D{},
		options.ListCollections().SetAuthorizedCollections(true))
	if err != nil {
		return report, explain(cfg, err)
	}
	report.SeesNothing = len(readable(names)) == 0
	return report, nil
}

// checkServer refuses a server older than Glint supports, and one that takes
// MongoDB's drivers without being MongoDB, which lacks what Glint needs.
func checkServer(ctx context.Context, cfg Config, client *mongo.Client) error {
	for _, host := range append(cfg.hosts(), cfg.Address) {
		host = strings.ToLower(host)
		switch {
		case strings.Contains(host, ".docdb.amazonaws.com") || strings.Contains(host, ".docdb-elastic.amazonaws.com"):
			return source.NewConnectError("This is Amazon DocumentDB, which takes MongoDB's drivers but isn't MongoDB, and lacks what Glint needs to read it.", nil)
		case strings.Contains(host, ".cosmos.azure.com"):
			return source.NewConnectError("This is Azure Cosmos DB, which takes MongoDB's drivers but isn't MongoDB, and lacks what Glint needs to read it.", nil)
		}
	}
	var info struct {
		VersionArray []int32 `bson:"versionArray"`
		Version      string  `bson:"version"`
	}
	if err := client.Database("admin").RunCommand(ctx, bson.D{{Key: "buildInfo", Value: 1}}).Decode(&info); err != nil {
		return explain(cfg, err)
	}
	if len(info.VersionArray) < 2 || info.VersionArray[0] < oldestMajor ||
		(info.VersionArray[0] == oldestMajor && info.VersionArray[1] < oldestMinor) {
		return source.NewConnectError(fmt.Sprintf("This server runs MongoDB %s, and Glint needs %d.%d or newer.", info.Version, oldestMajor, oldestMinor), nil)
	}
	// A server that says it's a new MongoDB but isn't one lacks $dateTrunc,
	// which charts' time grains need. On a collection that doesn't exist this
	// reads nothing.
	err := client.Database(cfg.Database).RunCommand(ctx, bson.D{
		{Key: "aggregate", Value: "glint-checks-what-this-server-can-do"},
		{Key: "pipeline", Value: bson.A{
			bson.D{{Key: "$limit", Value: 1}},
			bson.D{{Key: "$project", Value: bson.D{{Key: "month", Value: bson.D{{Key: "$dateTrunc", Value: bson.D{
				{Key: "date", Value: "$$NOW"}, {Key: "unit", Value: "month"},
			}}}}}}},
		}},
		{Key: "cursor", Value: bson.D{}},
	}).Err()
	var cmd mongo.CommandError
	switch {
	case err == nil:
		return nil
	// InvalidPipelineOperator, or a server's own words for it.
	case errors.As(err, &cmd) && (cmd.Code == 168 || strings.Contains(cmd.Message, "Unrecognized expression")):
		return source.NewConnectError("This server takes MongoDB's drivers, but lacks what Glint needs to read it, such as $dateTrunc. Glint needs MongoDB itself, 5.0 or newer.", err)
	// Unauthorized: a user who can't read the database finds out from what's readable.
	case errors.As(err, &cmd) && cmd.Code == 13:
		return nil
	}
	return explain(cfg, err)
}

// writes are the actions that change data, or who can.
var writes = map[string]bool{
	"insert": true, "update": true, "remove": true, "createCollection": true, "dropCollection": true,
	"createIndex": true, "dropIndex": true, "dropDatabase": true, "renameCollectionSameDB": true,
	"collMod": true, "convertToCapped": true, "emptycapped": true, "createUser": true, "grantRole": true,
}

// canWrite asks MongoDB what the user may do, for the database or any.
func canWrite(ctx context.Context, cfg Config, client *mongo.Client) (bool, error) {
	var status struct {
		AuthInfo struct {
			Privileges []struct {
				Resource struct {
					DB          *string `bson:"db"`
					AnyResource bool    `bson:"anyResource"`
				} `bson:"resource"`
				Actions []string `bson:"actions"`
			} `bson:"authenticatedUserPrivileges"`
		} `bson:"authInfo"`
	}
	err := client.Database(cfg.AuthDatabase).RunCommand(ctx, bson.D{{Key: "connectionStatus", Value: 1}, {Key: "showPrivileges", Value: true}}).Decode(&status)
	if err != nil {
		return false, err
	}
	for _, p := range status.AuthInfo.Privileges {
		if !p.Resource.AnyResource && (p.Resource.DB == nil || (*p.Resource.DB != "" && *p.Resource.DB != cfg.Database)) {
			continue
		}
		for _, a := range p.Actions {
			if writes[a] {
				return true, nil
			}
		}
	}
	return false, nil
}

// readable leaves out the collections MongoDB keeps for itself.
func readable(names []string) []string {
	var out []string
	for _, n := range names {
		if !strings.HasPrefix(n, "system.") {
			out = append(out, n)
		}
	}
	return out
}

// explain turns a driver's error into one written for the user. The driver's
// own messages can name servers and ports, so they go only to the logs.
func explain(cfg Config, err error) error {
	say := func(format string, args ...any) error {
		return source.NewConnectError(fmt.Sprintf(format, args...), err)
	}
	atlas := strings.Contains(strings.ToLower(cfg.Address), ".mongodb.net")
	accessList := ""
	if atlas {
		accessList = " On Atlas, also check that the cluster's IP access list has Glint's address."
	}
	var (
		cmd mongo.CommandError
		dns *net.DNSError
	)
	text := err.Error()
	switch {
	case errors.As(err, &cmd) && cmd.Code == 18, strings.Contains(text, "AuthenticationFailed"),
		strings.Contains(text, "auth error") && strings.Contains(text, "Authentication failed"):
		return say("The username or password is wrong, or the user isn't in the sign-in database %q.", cfg.AuthDatabase)
	case errors.As(err, &cmd) && cmd.Code == 13:
		return say("The user isn't allowed to do this: %s", cmd.Message)
	case errors.As(err, &dns), strings.Contains(text, "no such host"), strings.Contains(text, "lookup "):
		return say("Can't find the address %q. Check the spelling.", cfg.Address)
	case strings.Contains(text, "x509:") || strings.Contains(text, "certificate"):
		return say("TLS failed: the server's certificate couldn't be verified. Check the address, or choose Require for TLS.")
	case strings.Contains(text, "tls:") || strings.Contains(text, "first record does not look like a TLS handshake"):
		return say("TLS failed: Glint and the server couldn't agree on a secure connection. Check whether the server uses TLS.")
	case errors.Is(err, context.Canceled):
		return err
	// The server hung up as soon as Glint spoke, which is what one does when only one side uses TLS.
	case strings.Contains(text, "Last error: EOF") || strings.Contains(text, "connection reset by peer"):
		if cfg.TLS == TLSOff {
			return say("The server closed the connection. If it uses TLS, choose Verify or Require.")
		}
		return say("TLS failed: the server closed the connection when Glint started TLS. Check whether the server uses TLS, or choose Off.")
	case strings.Contains(text, "server selection") || errors.Is(err, context.DeadlineExceeded) || mongo.IsTimeout(err) || mongo.IsNetworkError(err):
		return say("Can't reach %s. Check the address, and that the server accepts connections from Glint.%s", cfg.Address, accessList)
	case errors.As(err, &cmd):
		return say("The server refused: %s", cmd.Message)
	}
	return say("Glint couldn't connect to %s.%s", cfg.Address, accessList)
}

// Query runs nothing yet: Glint reads MongoDB's schemas, and queries come next.
func (cfg Config) Query(context.Context, string, []source.Param, source.Limits) (*source.Result, error) {
	return nil, &source.QueryError{Message: "Glint can't run queries on MongoDB yet. It reads its collections and fields for now."}
}
