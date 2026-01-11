# Multi-Shard Support Guide

The Screeps MCP now supports **simultaneous connections to all four shards** (shard0-shard3), allowing you to monitor and manage your entire Screeps empire from a single interface!

## What's New

### Multi-Shard WebSocket Connections
- The MCP now establishes WebSocket connections to **all configured shards simultaneously**
- Real-time console monitoring across all shards
- Independent console buffers for each shard
- Automatic reconnection handling per shard

### Enhanced Commands
All existing commands now support multi-shard operations:

#### Commands with Optional Shard Parameter
These commands accept a `shard` parameter. When omitted, they query **all connected shards**:

- **`get_console`** - Get logs from one shard or all shards
- **`check_for_errors`** - Check errors on one shard or all shards  
- **`troubleshoot_bot`** - Health check for one shard or all shards

#### Commands with Default Shard Parameter
These commands work on a specific shard (defaults to `SCREEPS_SHARD` from .env):

- **`execute_command`** - Execute console commands
- **`get_memory`** / **`set_memory`** - Access bot memory
- **`get_room_terrain`** / **`get_room_status`** / **`get_room_objects`** - Room info
- **`get_game_time`** - Get current game tick
- **`analyze_performance`** - Analyze CPU and performance

### New Multi-Shard Commands

#### `get_multishard_overview`
Get a consolidated overview of your bot's status across all shards.

**Returns:**
```json
{
  "user": {
    "username": "YourName",
    "gcl": 1747,
    "cpu": 250,
    "cpuShard": {
      "shard0": 230,
      "shard1": 20,
      "shard2": 0,
      "shard3": 0
    }
  },
  "shards": {
    "shard0": { "rooms": 5, "creeps": 42, "cpu": 9500 },
    "shard1": { "rooms": 2, "creeps": 18, "cpu": 9800 },
    ...
  },
  "connectedShards": ["shard0", "shard1", "shard2", "shard3"]
}
```

#### `get_shard_connections`
Check WebSocket connection status for all shards.

**Returns:**
```json
{
  "status": "connected",
  "connectedShards": ["shard0", "shard1", "shard2", "shard3"],
  "shards": {
    "shard0": { "status": "connected", "bufferSize": 45 },
    "shard1": { "status": "connected", "bufferSize": 12 },
    ...
  }
}
```

## Configuration

### Environment Variables

Edit your `.env` file:

```env
# Your authentication token
SCREEPS_TOKEN=your-token-here

# Default shard (when not specified in commands)
SCREEPS_SHARD=shard0

# Shards to connect via WebSocket (comma-separated)
# The MCP will establish connections to ALL listed shards
SCREEPS_SHARDS=shard0,shard1,shard2,shard3
```

### Selective Shard Monitoring

If you only want to monitor specific shards, modify `SCREEPS_SHARDS`:

```env
# Only monitor shard0 and shard1
SCREEPS_SHARDS=shard0,shard1
```

## Usage Examples

### Get Console Logs from All Shards

```javascript
// Get logs from all connected shards
get_console()

// Returns:
{
  "shards": {
    "shard0": { "logs": [...], "count": 45 },
    "shard1": { "logs": [...], "count": 12 },
    "shard2": { "logs": [...], "count": 8 },
    "shard3": { "logs": [...], "count": 0 }
  },
  "connectedShards": ["shard0", "shard1", "shard2", "shard3"]
}
```

### Get Console Logs from Specific Shard

```javascript
// Get logs from only shard1
get_console({ shard: "shard1" })

// Returns:
{
  "logs": ["[shard1] Game started", "..."],
  "count": 12,
  "shard": "shard1"
}
```

### Execute Commands on Different Shards

```javascript
// Execute on shard0
execute_command({ 
  command: "Object.keys(Game.creeps).length",
  shard: "shard0"
})

// Execute on shard2
execute_command({ 
  command: "Memory.config.autoBuild = true",
  shard: "shard2"
})
```

### Health Check Across All Shards

```javascript
// Check all shards
troubleshoot_bot()

// Returns comprehensive health data for all shards:
{
  "timestamp": "2026-01-08T...",
  "user": { ... },
  "shards": {
    "shard0": { 
      "performance": { "cpu": 9500, "rooms": 5 },
      "recommendations": ["✅ Bot appears healthy!"]
    },
    "shard1": { ... },
    ...
  },
  "errors": { "totalErrors": 0, "shards": {...} }
}
```

### Check Errors on Specific Shard

```javascript
// Check only shard1 for errors
check_for_errors({ shard: "shard1" })

// Returns:
{
  "hasErrors": false,
  "errorCount": 0,
  "errors": [],
  "shard": "shard1"
}
```

## How It Works

### WebSocket Connection Management

1. **Initialization**: On startup, the MCP reads `SCREEPS_SHARDS` from `.env`
2. **Parallel Connections**: Creates separate WebSocket connections for each shard
3. **Independent Buffers**: Each shard maintains its own console log buffer (200 entries max)
4. **Status Tracking**: Monitors connection status per shard
5. **Automatic Recovery**: Attempts to reconnect failed shards

### Console Log Aggregation

- Each shard's console output is captured in real-time via WebSocket
- Logs are stored in per-shard buffers
- When querying all shards, logs from all buffers are returned
- Each shard's logs are clearly labeled with the shard name

## Benefits

### 🌐 Unified Monitoring
Monitor your entire multi-shard empire from one interface - no need to switch contexts or run multiple MCP instances.

### 📊 Comprehensive Analytics
- See aggregate statistics across all shards
- Compare performance between shards
- Identify shard-specific issues quickly

### ⚡ Real-Time Insights
- WebSocket connections provide instant console feedback
- Track events across multiple shards simultaneously
- Immediate error detection across your entire operation

### 🎯 Flexible Queries
- Query all shards at once or target specific shards
- Mix and match as needed for your workflow
- Default shard fallback for convenience

## Troubleshooting

### Some Shards Not Connecting

Check the startup logs:
```
✅ WebSocket ready for real-time console monitoring on 3 shard(s):
   - shard0
   - shard1
   - shard2
⚠️  WebSocket failed for 1 shard(s):
   - shard3: Connection timeout
```

**Solutions:**
1. Verify you have activity on that shard (bot code deployed)
2. Check if the shard name is correct in `SCREEPS_SHARDS`
3. Ensure your account has access to that shard

### High Memory Usage

If monitoring all 4 shards with high console activity:
- Each shard buffer holds max 200 log entries
- Use `clearBuffer: true` in `get_console` to clear old logs
- Reduce shards in `SCREEPS_SHARDS` to only active ones

### Commands Default to Wrong Shard

Set `SCREEPS_SHARD` in `.env` to your primary shard:
```env
SCREEPS_SHARD=shard1  # Your main shard
```

## Migration from Single-Shard

Your existing setup will continue to work! The changes are **backwards compatible**:

- Old `.env` files work without modification
- Single-shard connections still supported
- All existing commands work exactly as before
- Simply add `SCREEPS_SHARDS` to enable multi-shard mode

## Performance Considerations

- **WebSocket Overhead**: ~50KB memory per shard connection
- **Log Buffer**: ~100-500KB per active shard (200 log entries)
- **Network**: Minimal - only console messages transmitted
- **CPU Impact**: Negligible - async event-driven architecture

## Advanced Usage

### Custom Shard Lists

```env
# Monitor only your active shards
SCREEPS_SHARDS=shard0,shard2

# Single shard (equivalent to old behavior)
SCREEPS_SHARDS=shard0
```

### Programmatic Shard Selection

Use the `shard` parameter in your queries:

```javascript
// Check each shard individually
for (const shard of ['shard0', 'shard1', 'shard2']) {
  const status = await analyze_performance({ shard });
  console.log(`${shard}:`, status);
}
```

## Future Enhancements

Planned improvements:
- Cross-shard resource tracking
- Shard comparison tools
- Aggregate statistics (total creeps across all shards, etc.)
- Shard-specific memory snapshots
- Multi-shard code deployment

## Questions?

Check out:
- [API Reference](API_REFERENCE.md) - Complete command documentation
- [Quick Start](QUICK_START.md) - Getting started guide
- [WebSocket Guide](WEBSOCKET_GUIDE.md) - WebSocket connection details

Happy multi-shard empire building! 🚀
