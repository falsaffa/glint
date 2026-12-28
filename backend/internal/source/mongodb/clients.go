package mongodb

import (
	"sync"
	"time"

	"go.mongodb.org/mongo-driver/v2/mongo"
)

// idle is how long a client is kept after its last use.
const idle = 10 * time.Minute

// kept are the clients for each connection's settings. A change to any
// setting, such as the password, makes a new client. Forget closes the old
// one at once.
var kept = struct {
	sync.Mutex
	clients map[Config]*keptClient
}{clients: map[Config]*keptClient{}}

type keptClient struct {
	client *mongo.Client
	// using is how many operations have the client now.
	using int
	// gone means it's no longer kept, and closes once nothing uses it.
	gone  bool
	timer *time.Timer
}

// use lends the client kept for cfg, making it if there's none. release gives
// it back, after which it closes once it's been idle long enough.
func (cfg Config) use() (client *mongo.Client, release func(), err error) {
	kept.Lock()
	defer kept.Unlock()
	k := kept.clients[cfg]
	if k == nil {
		client, err := connect(cfg)
		if err != nil {
			return nil, nil, err
		}
		k = &keptClient{client: client}
		kept.clients[cfg] = k
	}
	k.using++
	if k.timer != nil {
		k.timer.Stop()
	}
	var once sync.Once
	return k.client, func() { once.Do(func() { k.release(cfg) }) }, nil
}

func (k *keptClient) release(cfg Config) {
	kept.Lock()
	defer kept.Unlock()
	k.using--
	if k.using > 0 {
		return
	}
	if k.gone {
		go disconnect(k.client)
		return
	}
	k.timer = time.AfterFunc(idle, func() {
		kept.Lock()
		defer kept.Unlock()
		if k.using == 0 && kept.clients[cfg] == k {
			delete(kept.clients, cfg)
			go disconnect(k.client)
		}
	})
}

// Forget closes the client kept for cfg, if there is one, once nothing uses
// it. Call it when a connection changes or is deleted.
func Forget(cfg Config) {
	kept.Lock()
	defer kept.Unlock()
	k := kept.clients[cfg]
	if k == nil {
		return
	}
	delete(kept.clients, cfg)
	k.gone = true
	if k.timer != nil {
		k.timer.Stop()
	}
	if k.using == 0 {
		go disconnect(k.client)
	}
}
