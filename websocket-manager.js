/**
 * WebSocket Manager for Screeps Console Logs
 * 
 * Maintains persistent WebSocket connections to Screeps for real-time console monitoring.
 * Now supports multiple shards simultaneously!
 */

import { ScreepsAPI } from 'screeps-api';

// Multi-shard support: Map of shard name -> API instance
const shardConnections = new Map();
const shardBuffers = new Map(); // shard -> { logs, results }
const MAX_BUFFER_SIZE = 200; // Keep last 200 log entries per shard
let globalConnectionStatus = 'disconnected';

/**
 * Initialize WebSocket connection to a specific shard
 */
async function initShardWebSocket(token, server, shard) {
  if (shardConnections.has(shard)) {
    const existing = shardConnections.get(shard);
    if (existing.status === 'connected') {
      console.error(`WebSocket already connected for ${shard}`);
      return existing.api;
    }
  }

  try {
    const serverUrl = new URL(server);
    
    const api = new ScreepsAPI({
      token: token,
      protocol: serverUrl.protocol.replace(':', ''),
      hostname: serverUrl.hostname,
      port: serverUrl.protocol === 'https:' ? 443 : 80,
      path: '/',
      shard: shard
    });

    console.error(`Connecting to Screeps WebSocket (${shard})...`);
    await api.socket.connect();
    
    // Initialize buffer for this shard
    if (!shardBuffers.has(shard)) {
      shardBuffers.set(shard, { logs: [], results: [] });
    }
    
    // Subscribe to console messages
    api.socket.subscribe('console', (event) => {
      try {
        const { messages } = event.data;
        const buffer = shardBuffers.get(shard);
        
        if (messages && buffer) {
          // Handle log messages
          if (messages.log && Array.isArray(messages.log)) {
            buffer.logs.push(...messages.log);
            // Keep buffer size manageable
            if (buffer.logs.length > MAX_BUFFER_SIZE) {
              buffer.logs = buffer.logs.slice(-MAX_BUFFER_SIZE);
            }
          }
          
          // Handle results (from console commands)
          if (messages.results && Array.isArray(messages.results)) {
            buffer.results.push(...messages.results);
            if (buffer.results.length > MAX_BUFFER_SIZE) {
              buffer.results = buffer.results.slice(-MAX_BUFFER_SIZE);
            }
          }
        }
      } catch (error) {
        console.error(`Error processing console message for ${shard}:`, error);
      }
    });

    // Handle connection errors
    api.socket.on('error', (error) => {
      console.error(`WebSocket error (${shard}):`, error);
      const conn = shardConnections.get(shard);
      if (conn) conn.status = 'error';
    });

    api.socket.on('close', () => {
      console.error(`WebSocket connection closed (${shard})`);
      const conn = shardConnections.get(shard);
      if (conn) conn.status = 'disconnected';
    });

    // Store connection info
    shardConnections.set(shard, { api, status: 'connected' });
    
    console.error(`✅ WebSocket connected to ${shard} successfully`);
    return api;
  } catch (error) {
    console.error(`❌ Failed to initialize WebSocket for ${shard}:`, error.message);
    shardConnections.set(shard, { api: null, status: 'error' });
    throw error;
  }
}

/**
 * Initialize WebSocket connections to all shards (or specific shards)
 */
export async function initWebSocket(token, server = 'https://screeps.com', shards = ['shard0', 'shard1', 'shard2', 'shard3']) {
  // Support single shard (backwards compatible)
  if (typeof shards === 'string') {
    shards = [shards];
  }

  const results = [];
  
  for (const shard of shards) {
    try {
      await initShardWebSocket(token, server, shard);
      results.push({ shard, success: true });
    } catch (error) {
      results.push({ shard, success: false, error: error.message });
    }
  }
  
  // Update global status
  const anyConnected = Array.from(shardConnections.values()).some(conn => conn.status === 'connected');
  globalConnectionStatus = anyConnected ? 'connected' : 'disconnected';
  
  return results;
}

/**
 * Get buffered console logs (single shard or all shards)
 */
export function getConsoleBuffer(shard = null) {
  if (shard) {
    // Get logs for specific shard
    const buffer = shardBuffers.get(shard);
    if (!buffer) {
      return { logs: [], results: [], count: 0, status: 'no connection', shard };
    }
    const conn = shardConnections.get(shard);
    return {
      logs: [...buffer.logs],
      results: [...buffer.results],
      count: buffer.logs.length,
      status: conn?.status || 'unknown',
      shard
    };
  }
  
  // Get logs from all shards
  const allLogs = {};
  for (const [shardName, buffer] of shardBuffers.entries()) {
    const conn = shardConnections.get(shardName);
    allLogs[shardName] = {
      logs: [...buffer.logs],
      results: [...buffer.results],
      count: buffer.logs.length,
      status: conn?.status || 'unknown'
    };
  }
  
  return {
    shards: allLogs,
    totalCount: Object.values(allLogs).reduce((sum, s) => sum + s.count, 0),
    status: globalConnectionStatus
  };
}

/**
 * Clear console buffer (single shard or all shards)
 */
export function clearConsoleBuffer(shard = null) {
  if (shard) {
    // Clear specific shard
    const buffer = shardBuffers.get(shard);
    if (!buffer) {
      return { cleared: 0, shard };
    }
    const oldCount = buffer.logs.length;
    buffer.logs = [];
    buffer.results = [];
    return { cleared: oldCount, shard };
  }
  
  // Clear all shards
  let totalCleared = 0;
  for (const buffer of shardBuffers.values()) {
    totalCleared += buffer.logs.length;
    buffer.logs = [];
    buffer.results = [];
  }
  return { cleared: totalCleared, allShards: true };
}

/**
 * Get connection status (all shards)
 */
export function getConnectionStatus() {
  const shardStatuses = {};
  for (const [shard, conn] of shardConnections.entries()) {
    const buffer = shardBuffers.get(shard);
    shardStatuses[shard] = {
      status: conn.status,
      connected: conn.status === 'connected',
      bufferSize: buffer ? buffer.logs.length : 0
    };
  }
  
  return {
    status: globalConnectionStatus,
    connected: globalConnectionStatus === 'connected',
    shards: shardStatuses,
    totalShards: shardConnections.size
  };
}

/**
 * Close WebSocket connection (single shard or all)
 */
export async function closeWebSocket(shard = null) {
  if (shard) {
    // Close specific shard
    const conn = shardConnections.get(shard);
    if (conn && conn.api && conn.api.socket) {
      try {
        await conn.api.socket.disconnect();
        conn.status = 'disconnected';
        console.error(`WebSocket disconnected (${shard})`);
      } catch (error) {
        console.error(`Error disconnecting WebSocket (${shard}):`, error);
      }
    }
    shardConnections.delete(shard);
  } else {
    // Close all shards
    for (const [shardName, conn] of shardConnections.entries()) {
      if (conn.api && conn.api.socket) {
        try {
          await conn.api.socket.disconnect();
          console.error(`WebSocket disconnected (${shardName})`);
        } catch (error) {
          console.error(`Error disconnecting WebSocket (${shardName}):`, error);
        }
      }
    }
    shardConnections.clear();
    globalConnectionStatus = 'disconnected';
  }
}

/**
 * Reconnect WebSocket if needed (single shard or all)
 */
export async function ensureConnection(token, server, shards) {
  const shardsToConnect = typeof shards === 'string' ? [shards] : shards;
  
  for (const shard of shardsToConnect) {
    const conn = shardConnections.get(shard);
    if (!conn || conn.status !== 'connected') {
      console.error(`Reconnecting WebSocket for ${shard}...`);
      try {
        await initShardWebSocket(token, server, shard);
      } catch (error) {
        console.error(`Failed to reconnect ${shard}:`, error.message);
      }
    }
  }
  
  return globalConnectionStatus === 'connected';
}

/**
 * Check if a specific shard is connected
 */
export function isShardConnected(shard) {
  const conn = shardConnections.get(shard);
  return conn && conn.status === 'connected';
}

/**
 * Get list of all connected shards
 */
export function getConnectedShards() {
  return Array.from(shardConnections.entries())
    .filter(([_, conn]) => conn.status === 'connected')
    .map(([shard, _]) => shard);
}


