# Multi-Shard Architecture

## System Architecture Diagram

```
┌─────────────────────────────────────────────────────────────────┐
│                     Screeps MCP Server                          │
│                                                                 │
│  ┌───────────────────────────────────────────────────────────┐ │
│  │                    Main Server (index.js)                 │ │
│  │                                                           │ │
│  │  • Tool Handlers                                          │ │
│  │  • Command Routing                                        │ │
│  │  • Shard Parameter Processing                            │ │
│  │  • Response Aggregation                                   │ │
│  └───────────────────┬───────────────────────────────────────┘ │
│                      │                                          │
│  ┌───────────────────▼───────────────────────────────────────┐ │
│  │          WebSocket Manager (websocket-manager.js)        │ │
│  │                                                           │ │
│  │  ┌─────────────┐  ┌─────────────┐  ┌─────────────┐      │ │
│  │  │  Shard 0    │  │  Shard 1    │  │  Shard 2    │  ... │ │
│  │  │             │  │             │  │             │      │ │
│  │  │ • API       │  │ • API       │  │ • API       │      │ │
│  │  │ • Status    │  │ • Status    │  │ • Status    │      │ │
│  │  │ • Buffer    │  │ • Buffer    │  │ • Buffer    │      │ │
│  │  │   - Logs    │  │   - Logs    │  │   - Logs    │      │ │
│  │  │   - Results │  │   - Results │  │   - Results │      │ │
│  │  └──────┬──────┘  └──────┬──────┘  └──────┬──────┘      │ │
│  │         │                │                │              │ │
│  └─────────┼────────────────┼────────────────┼──────────────┘ │
│            │                │                │                 │
└────────────┼────────────────┼────────────────┼─────────────────┘
             │                │                │
             │ WebSocket      │ WebSocket      │ WebSocket
             │                │                │
┌────────────▼────────────────▼────────────────▼─────────────────┐
│                    Screeps Game Server                          │
│                   (https://screeps.com)                         │
│                                                                 │
│  ┌──────────────┐  ┌──────────────┐  ┌──────────────┐         │
│  │   Shard 0    │  │   Shard 1    │  │   Shard 2    │   ...   │
│  │              │  │              │  │              │         │
│  │  Your Bot    │  │  Your Bot    │  │  Your Bot    │         │
│  │  Console ────┼──│  Console ────┼──│  Console ────┼─────►   │
│  │  Memory      │  │  Memory      │  │  Memory      │         │
│  │  Game State  │  │  Game State  │  │  Game State  │         │
│  └──────────────┘  └──────────────┘  └──────────────┘         │
└─────────────────────────────────────────────────────────────────┘
```

## Data Flow

### 1. Initialization (Startup)
```
┌─────────┐
│ .env    │
│ SCREEPS_│ ──┐
│ SHARDS  │   │
└─────────┘   │
              ▼
        ┌──────────────┐      ┌─────────────────────────┐
        │ Parse Shards │─────►│ ["shard0", "shard1", …] │
        └──────────────┘      └─────────────────────────┘
                                        │
                                        ▼
                              ┌──────────────────┐
                              │ For each shard:  │
                              │ - Create API     │
                              │ - Connect WS     │
                              │ - Create Buffer  │
                              │ - Set Listeners  │
                              └──────────────────┘
```

### 2. Console Logs Flow (Real-Time)
```
Screeps Server                 WebSocket Manager           User Query
─────────────                  ─────────────────           ──────────

Game Tick ──► Console Event ──► Subscribe Handler
                                       │
                                       ▼
                               Parse Messages
                                       │
                              ┌────────┴────────┐
                              │                 │
                          Log Entry         Result Entry
                              │                 │
                              ▼                 ▼
                        logs: []          results: []
                        (Buffer)          (Buffer)
                              │                 │
                              └────────┬────────┘
                                       │
                                       ▼
                                 Store by Shard
                              (shardBuffers Map)
                                       │
                        ┌──────────────┼──────────────┐
                        │              │              │
                    Shard0:        Shard1:        Shard2:
                    Buffer         Buffer         Buffer
                        │              │              │
                        └──────────────┼──────────────┘
                                       │
                                       │  get_console()
                                       │◄─────────────
                                       │
                                       ▼
                              Return logs from
                              one or all shards
```

### 3. Command Execution Flow
```
User Command                    MCP Server                 Screeps
────────────                    ──────────                 ───────

execute_command({          ┌──► Parse shard param
  command: "...",          │    (default: SCREEPS_SHARD)
  shard: "shard1"          │
})                         │
    │                      │
    └──────────────────────┘
                                       │
                                       ▼
                              Create HTTP Request
                                       │
                                       ▼
                              POST /api/user/console
                              { expression, shard }
                                       │
                                       ├──────────────────────►
                                       │
                                       │         Execute in Game
                                       │         (next tick)
                                       │                 │
                                       │                 ▼
                              WebSocket  ◄────────── Console Output
                              receives result
                                       │
                                       ▼
                              Add to buffer[shard]
                                       │
                                       ▼
                              User can retrieve
                              via get_console()
```

### 4. Multi-Shard Query Flow
```
User: troubleshoot_bot()     │
(no shard specified)          │
              │               │
              ▼               │
      Check shard param       │
      (null = all shards)     │
              │               │
              ▼               │
   shards = [shard0, shard1, shard2, shard3]
              │
              ▼
     ┌────────┴────────┬─────────────┬──────────┐
     │                 │             │          │
   Query             Query         Query      Query
   shard0            shard1        shard2     shard3
     │                 │             │          │
     ▼                 ▼             ▼          ▼
   Result0           Result1       Result2    Result3
     │                 │             │          │
     └────────┬────────┴─────────────┴──────────┘
              │
              ▼
      Aggregate Results
              │
              ▼
      {
        shards: {
          shard0: { ... },
          shard1: { ... },
          shard2: { ... },
          shard3: { ... }
        },
        totals: { ... }
      }
```

## Memory Layout

### WebSocket Manager State
```javascript
shardConnections: Map {
  "shard0" => {
    api: ScreepsAPI { ... },
    status: "connected"
  },
  "shard1" => {
    api: ScreepsAPI { ... },
    status: "connected"
  },
  ...
}

shardBuffers: Map {
  "shard0" => {
    logs: ["log1", "log2", ...],    // Max 200 entries
    results: ["result1", ...]        // Max 200 entries
  },
  "shard1" => {
    logs: [...],
    results: [...]
  },
  ...
}

globalConnectionStatus: "connected"  // or "disconnected"
```

## Request/Response Examples

### Single Shard Query
```
Request:  get_console({ shard: "shard1" })
          │
          ▼
Process:  • Check shardBuffers.get("shard1")
          • Get connection status
          • Return shard-specific data
          │
          ▼
Response: {
            logs: [...],
            results: [...],
            count: 12,
            shard: "shard1",
            status: "connected"
          }
```

### Multi-Shard Query
```
Request:  get_console()  // No shard param
          │
          ▼
Process:  • Loop through all shardBuffers
          • Aggregate data by shard
          • Get all connection statuses
          │
          ▼
Response: {
            shards: {
              shard0: { logs: [...], count: 45 },
              shard1: { logs: [...], count: 12 },
              shard2: { logs: [...], count: 8 },
              shard3: { logs: [...], count: 0 }
            },
            totalCount: 65,
            connectedShards: ["shard0", "shard1", "shard2", "shard3"]
          }
```

## Concurrency & Thread Safety

### Node.js Event Loop
```
Main Thread (Single Threaded)
  │
  ├─► WebSocket Event: shard0 message ──► Buffer Update (shard0)
  │
  ├─► WebSocket Event: shard1 message ──► Buffer Update (shard1)
  │
  ├─► User Request: get_console() ──────► Read all buffers
  │
  └─► Timer: Connection check ───────────► Reconnect if needed
```

**Note:** No locks needed - Node.js is single-threaded with async I/O

## Error Handling & Resilience

### Connection Failures
```
Connection Attempt
        │
        ▼
   ┌─────────┐
   │ Success?│
   └────┬────┘
        │
    ┌───┴───┐
    │       │
   Yes      No
    │       │
    │       ▼
    │   Log Error
    │   Set status = "error"
    │   Continue with other shards
    │       │
    └───────┴──► Other shards still work
```

### Partial Failures
```
4 Shards Configured
        │
        ├─► shard0: ✅ Connected
        ├─► shard1: ✅ Connected
        ├─► shard2: ❌ Failed (timeout)
        └─► shard3: ✅ Connected

Result:
  • MCP still works
  • 3/4 shards available
  • Queries to shard2 return "no connection"
  • Multi-shard queries skip shard2
  • User can still use all other features
```

## Scalability Considerations

### Current Design (4 Shards)
- **Connections:** 4 WebSocket connections
- **Memory:** ~2-3 MB total
- **CPU:** Negligible (<1%)
- **Network:** ~1-4 KB/sec

### Potential Scale (More Shards)
The design supports arbitrary numbers of shards:
```javascript
SCREEPS_SHARDS=shard0,shard1,shard2,shard3,shard4,shard5,...
```

**Limits:**
- Node.js handles 100+ concurrent connections easily
- Memory scales linearly (~500KB per shard)
- No performance issues expected up to 20+ shards
