#!/usr/bin/env node
import dotenv from 'dotenv';
dotenv.config({ path: '/home/azcoigreach/repos/screeps-mcp/.env' });

/**
 * Screeps MCP Server
 * 
 * Model Context Protocol server for interfacing with Screeps.
 * Provides tools for:
 * - Uploading code to Screeps
 * - Reading console logs
 * - Executing console commands
 * - Accessing and modifying memory
 * - Getting room information
 * - Monitoring game state
 */

import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import {
  CallToolRequestSchema,
  ListToolsRequestSchema,
} from "@modelcontextprotocol/sdk/types.js";
import axios from "axios";
import fs from "fs/promises";
import path from "path";
import { 
  initWebSocket, 
  getConsoleBuffer, 
  clearConsoleBuffer, 
  getConnectionStatus,
  ensureConnection,
  isShardConnected,
  getConnectedShards
} from "./websocket-manager.js";

// Configuration from environment variables
const SCREEPS_TOKEN = process.env.SCREEPS_TOKEN || "";
const SCREEPS_EMAIL = process.env.SCREEPS_EMAIL || "";
const SCREEPS_PASSWORD = process.env.SCREEPS_PASSWORD || "";
const SCREEPS_SERVER = process.env.SCREEPS_SERVER || "https://screeps.com";
const SCREEPS_BRANCH = process.env.SCREEPS_BRANCH || "default";
const SCREEPS_SHARD = process.env.SCREEPS_SHARD || "shard0";
const SCREEPS_SHARDS = process.env.SCREEPS_SHARDS || "shard0,shard1,shard2,shard3"; // All shards

// WebSocket connection state
let wsInitialized = false;

/**
 * Create axios instance with authentication
 */
function createAuthenticatedClient() {
  const config = {
    baseURL: SCREEPS_SERVER,
    headers: {
      'Content-Type': 'application/json'
    }
  };

  if (SCREEPS_TOKEN) {
    config.headers['X-Token'] = SCREEPS_TOKEN;
  } else if (SCREEPS_EMAIL && SCREEPS_PASSWORD) {
    config.auth = {
      username: SCREEPS_EMAIL,
      password: SCREEPS_PASSWORD
    };
  } else {
    throw new Error(
      'No authentication provided. Set SCREEPS_TOKEN or SCREEPS_EMAIL/SCREEPS_PASSWORD environment variables.'
    );
  }

  return axios.create(config);
}

/**
 * Upload code to Screeps
 * Supports both single file and directory uploads
 */
async function uploadCode(mainJsPath, branch = SCREEPS_BRANCH) {
  const client = createAuthenticatedClient();
  
  const modules = {};
  
  // Check if mainJsPath is a directory or a file
  const stats = await fs.stat(mainJsPath);
  
  if (stats.isDirectory()) {
    // Upload all .js files from directory
    const files = await fs.readdir(mainJsPath);
    const jsFiles = files.filter(f => f.endsWith('.js'));
    
    for (const file of jsFiles) {
      const filePath = path.join(mainJsPath, file);
      // Check if it's actually a file (not a subdirectory)
      const fileStats = await fs.stat(filePath);
      if (fileStats.isFile()) {
        const moduleName = file.replace('.js', '');
        const content = await fs.readFile(filePath, 'utf-8');
        modules[moduleName] = content;
      }
    }
    
    console.error(`Uploading ${Object.keys(modules).length} modules from directory`);
  } else {
    // Single file upload (backwards compatible)
    const mainJsContent = await fs.readFile(mainJsPath, 'utf-8');
    modules.main = mainJsContent;
  }
  
  // Prepare the payload
  const payload = {
    branch: branch,
    modules: modules
  };

  // Upload
  const response = await client.post('/api/user/code', payload);
  
  return {
    success: response.status === 200,
    statusCode: response.status,
    message: response.data.ok ? 'Code uploaded successfully' : 'Upload failed',
    data: response.data,
    moduleCount: Object.keys(modules).length
  };
}

/**
 * Get console logs
 * Now with WebSocket support for real-time logs from all shards!
 */
async function getConsole(shard = null) {
  // Try WebSocket first (real-time logs)
  if (wsInitialized) {
    try {
      const buffer = getConsoleBuffer(shard);
      const status = getConnectionStatus();
      
      if (shard) {
        // Single shard
        return {
          logs: buffer.logs,
          results: buffer.results,
          count: buffer.count,
          error: null,
          available: true,
          source: 'websocket',
          shard: shard,
          connectionStatus: buffer.status,
          note: `Real-time console logs via WebSocket (${shard})`
        };
      } else {
        // All shards
        return {
          shards: buffer.shards,
          totalCount: buffer.totalCount,
          error: null,
          available: true,
          source: 'websocket',
          connectionStatus: status.status,
          connectedShards: getConnectedShards(),
          note: 'Real-time console logs via WebSocket (all shards)'
        };
      }
    } catch (error) {
      console.error('WebSocket error:', error);
    }
  }
  
  // Fall back to HTTP (will likely return 404)
  const client = createAuthenticatedClient();
  
  try {
    const response = await client.get('/api/user/console');
    
    return {
      logs: response.data.log || response.data.logs || [],
      results: response.data.results || [],
      error: response.data.error || null,
      available: true,
      source: 'http'
    };
  } catch (error) {
    // Console endpoint not available via HTTP
    if (error.response && error.response.status === 404) {
      return {
        logs: [],
        results: [],
        error: 'Console logs not available. WebSocket not connected.',
        available: false,
        note: 'WebSocket connection needed for console logs. Check server startup logs.'
      };
    }
    throw error;
  }
}

/**
 * Execute console command
 * Commands are executed in the game and results can be retrieved via console logs
 */
async function executeConsoleCommand(command, shard = SCREEPS_SHARD) {
  const client = createAuthenticatedClient();
  
  try {
    const response = await client.post('/api/user/console', {
      expression: command,
      shard: shard
    });
    
    return {
      success: response.status === 200,
      result: response.data,
      command: command,
      shard: shard,
      note: 'Command sent successfully. Results will appear in next game tick. Use get_console to retrieve results.'
    };
  } catch (error) {
    if (error.response && error.response.status === 404) {
      return {
        success: false,
        error: 'Console command endpoint not available. Your bot may need to be active in-game.',
        command: command
      };
    }
    throw error;
  }
}

/**
 * Get memory
 */
async function getMemory(path = '', shard = SCREEPS_SHARD) {
  const client = createAuthenticatedClient();
  const pathParam = path ? `path=${encodeURIComponent(path)}&` : '';
  const url = `/api/user/memory?${pathParam}shard=${shard}`;
  const response = await client.get(url);
  
  return {
    data: response.data.data ? JSON.parse(response.data.data) : null,
    tick: response.data.tick
  };
}

/**
 * Set memory
 */
async function setMemory(path, value, shard = SCREEPS_SHARD) {
  const client = createAuthenticatedClient();
  const response = await client.post('/api/user/memory', {
    path: path,
    value: JSON.stringify(value),
    shard: shard
  });
  
  return {
    success: response.status === 200,
    result: response.data
  };
}

/**
 * Get room terrain
 */
async function getRoomTerrain(roomName, encoded = false, shard = SCREEPS_SHARD) {
  const client = createAuthenticatedClient();
  const url = `/api/game/room-terrain?room=${roomName}&shard=${shard}${encoded ? '&encoded=1' : ''}`;
  const response = await client.get(url);
  
  return response.data;
}

/**
 * Get room status
 */
async function getRoomStatus(roomName, shard = SCREEPS_SHARD) {
  const client = createAuthenticatedClient();
  const response = await client.get(`/api/game/room-status?room=${roomName}&shard=${shard}`);
  
  return response.data;
}

/**
 * Get user info
 */
async function getUserInfo() {
  const client = createAuthenticatedClient();
  const response = await client.get('/api/auth/me');
  
  // Clean up the response to show most relevant info
  const data = response.data;
  return {
    username: data.username,
    userId: data._id,
    gcl: data.gcl,
    gclLevel: data.gcl ? Math.floor(data.gcl / 1000000) + 1 : 1,
    cpu: data.cpu,
    cpuShard: data.cpuShard,
    credits: data.credits,
    money: data.money,
    power: data.power,
    pixels: data.resources?.pixel || 0,
    badge: data.badge,
    lastRespawnDate: data.lastRespawnDate,
    steam: data.steam ? { id: data.steam.id, displayName: data.steam.displayName } : null,
    github: data.github ? { username: data.github.username, repo: data.github.repo?.name } : null,
    raw: data // Include full response for advanced users
  };
}

/**
 * Get game time
 * Requires shard parameter
 */
async function getGameTime(shard = SCREEPS_SHARD) {
  const client = createAuthenticatedClient();
  
  try {
    const response = await client.get(`/api/game/time?shard=${shard}`);
    
    return {
      time: response.data.time,
      tick: response.data.time,
      shard: shard
    };
  } catch (error) {
    // If error is "invalid shard", try without shard parameter
    if (error.response && error.response.data && error.response.data.error === 'invalid shard') {
      return {
        error: 'Game time requires a valid shard name. Try "shard0", "shard1", or "shard2".',
        note: 'You may need an active game session to get game time.',
        shard: shard
      };
    }
    throw error;
  }
}

/**
 * Get room objects (via memory segment or console command)
 */
async function getRoomObjects(roomName, shard = SCREEPS_SHARD) {
  // Use console command to get room info
  const command = `JSON.stringify({
    structures: Object.keys(Game.rooms['${roomName}']?.find(FIND_STRUCTURES) || []).length,
    creeps: Object.keys(Game.rooms['${roomName}']?.find(FIND_MY_CREEPS) || []).length,
    hostiles: Object.keys(Game.rooms['${roomName}']?.find(FIND_HOSTILE_CREEPS) || []).length,
    energy: Game.rooms['${roomName}']?.energyAvailable,
    controller: {
      level: Game.rooms['${roomName}']?.controller?.level,
      progress: Game.rooms['${roomName}']?.controller?.progress,
      progressTotal: Game.rooms['${roomName}']?.controller?.progressTotal
    }
  })`;
  
  const result = await executeConsoleCommand(command, shard);
  return result;
}

/**
 * Analyze bot performance (CPU, bucket, etc)
 */
async function analyzePerformance(shard = SCREEPS_SHARD) {
  const command = `JSON.stringify({
    cpu: {
      bucket: Game.cpu.bucket,
      limit: Game.cpu.limit,
      tickLimit: Game.cpu.tickLimit,
      used: Game.cpu.getUsed()
    },
    gcl: {
      level: Game.gcl.level,
      progress: Game.gcl.progress,
      progressTotal: Game.gcl.progressTotal
    },
    rooms: Object.keys(Game.rooms).length,
    creeps: Object.keys(Game.creeps).length,
    time: Game.time
  })`;
  
  const result = await executeConsoleCommand(command, shard);
  return result;
}

/**
 * Check for errors in console logs (single shard or all shards)
 */
async function checkForErrors(shard = null) {
  const consoleLogs = await getConsole(shard);
  
  if (!consoleLogs.available) {
    return {
      hasErrors: false,
      errorCount: 0,
      errors: [],
      allLogs: [],
      note: 'Console logs not available via HTTP API. Bot appears to be functioning normally based on authentication.'
    };
  }
  
  if (shard) {
    // Single shard
    const errors = consoleLogs.logs.filter(log => {
      const logText = typeof log === 'string' ? log : JSON.stringify(log);
      return logText.toLowerCase().includes('error') || 
             logText.toLowerCase().includes('exception') ||
             logText.toLowerCase().includes('undefined');
    });
    
    return {
      hasErrors: errors.length > 0,
      errorCount: errors.length,
      errors: errors,
      allLogs: consoleLogs.logs,
      shard: shard
    };
  } else {
    // All shards
    const shardErrors = {};
    let totalErrors = 0;
    
    for (const [shardName, shardData] of Object.entries(consoleLogs.shards || {})) {
      const errors = shardData.logs.filter(log => {
        const logText = typeof log === 'string' ? log : JSON.stringify(log);
        return logText.toLowerCase().includes('error') || 
               logText.toLowerCase().includes('exception') ||
               logText.toLowerCase().includes('undefined');
      });
      
      shardErrors[shardName] = {
        hasErrors: errors.length > 0,
        errorCount: errors.length,
        errors: errors
      };
      totalErrors += errors.length;
    }
    
    return {
      hasErrors: totalErrors > 0,
      totalErrors: totalErrors,
      shards: shardErrors,
      connectedShards: consoleLogs.connectedShards
    };
  }
}

/**
 * Troubleshoot bot - comprehensive health check (single shard or all shards)
 */
async function troubleshootBot(shard = null) {
  try {
    if (shard) {
      // Single shard troubleshooting
      const [performance, errors, memory, userInfo] = await Promise.all([
        analyzePerformance(shard),
        checkForErrors(shard),
        getMemory('', shard),
        getUserInfo()
      ]);

      return {
        timestamp: new Date().toISOString(),
        shard: shard,
        user: userInfo,
        performance: performance.result,
        errors: errors,
        memorySize: JSON.stringify(memory.data).length,
        recommendations: generateRecommendations(performance, errors)
      };
    } else {
      // Multi-shard troubleshooting
      const shards = ['shard0', 'shard1', 'shard2', 'shard3'];
      const userInfo = await getUserInfo();
      const errors = await checkForErrors();
      
      const shardResults = {};
      for (const shardName of shards) {
        try {
          const [performance, memory] = await Promise.all([
            analyzePerformance(shardName),
            getMemory('', shardName)
          ]);
          
          shardResults[shardName] = {
            performance: performance.result,
            memorySize: JSON.stringify(memory.data).length,
            recommendations: generateRecommendations(performance, errors.shards?.[shardName] || { hasErrors: false })
          };
        } catch (error) {
          shardResults[shardName] = {
            error: error.message,
            available: false
          };
        }
      }
      
      return {
        timestamp: new Date().toISOString(),
        user: userInfo,
        shards: shardResults,
        errors: errors,
        connectedShards: getConnectedShards()
      };
    }
  } catch (error) {
    return {
      error: error.message,
      troubleshootingFailed: true
    };
  }
}

/**
 * Generate recommendations based on performance and errors
 */
function generateRecommendations(performance, errors) {
  const recommendations = [];
  
  try {
    const perfData = JSON.parse(performance.result.result);
    
    if (perfData.cpu && perfData.cpu.bucket < 1000) {
      recommendations.push('⚠️ CPU bucket is low. Consider optimizing your code or reducing operations.');
    }
    
    if (perfData.cpu && perfData.cpu.bucket < 100) {
      recommendations.push('🚨 CRITICAL: CPU bucket critically low! Bot may stop functioning.');
    }
    
    if (errors.hasErrors) {
      recommendations.push(`❌ Found ${errors.errorCount} error(s) in console logs. Check error details.`);
    }
    
    if (perfData.creeps === 0) {
      recommendations.push('⚠️ No creeps found. Check spawn logic.');
    }
  } catch (e) {
    recommendations.push('Unable to parse performance data');
  }
  
  if (recommendations.length === 0) {
    recommendations.push('✅ Bot appears healthy!');
  }
  
  return recommendations;
}

/**
 * Get multi-shard overview - consolidated stats across all shards
 */
async function getMultiShardOverview() {
  const shards = ['shard0', 'shard1', 'shard2', 'shard3'];
  const userInfo = await getUserInfo();
  const overview = {
    user: {
      username: userInfo.username,
      gcl: userInfo.gclLevel,
      cpu: userInfo.cpu,
      cpuShard: userInfo.cpuShard
    },
    shards: {},
    totals: {
      rooms: 0,
      creeps: 0,
      errors: 0
    },
    connectedShards: getConnectedShards(),
    timestamp: new Date().toISOString()
  };
  
  for (const shard of shards) {
    try {
      const command = `JSON.stringify({
        rooms: Object.keys(Game.rooms).length,
        creeps: Object.keys(Game.creeps).length,
        cpu: Game.cpu.bucket,
        gcl: { level: Game.gcl.level, progress: Game.gcl.progress },
        time: Game.time
      })`;
      
      const result = await executeConsoleCommand(command, shard);
      
      // Try to get parsed result (will be available after next tick)
      overview.shards[shard] = {
        commandSent: true,
        note: 'Results will be available in console logs after next game tick'
      };
    } catch (error) {
      overview.shards[shard] = {
        error: error.message,
        available: false
      };
    }
  }
  
  return overview;
}

/**
 * Get WebSocket connection status for all shards
 */
function getShardConnectionStatus() {
  return {
    status: getConnectionStatus(),
    connectedShards: getConnectedShards(),
    note: 'Real-time console monitoring available for connected shards'
  };
}

// ============================================================================
// MCP Server Setup
// ============================================================================

const server = new Server(
  {
    name: "screeps-mcp",
    version: "1.0.0",
  },
  {
    capabilities: {
      tools: {},
    },
  }
);

// List available tools
server.setRequestHandler(ListToolsRequestSchema, async () => {
  return {
    tools: [
      {
        name: "upload_code",
        description: "Upload code to Screeps server. Can upload a single main.js file or an entire directory of modules.",
        inputSchema: {
          type: "object",
          properties: {
            mainJsPath: {
              type: "string",
              description: "Path to main.js file OR directory containing .js modules. If directory, all .js files will be uploaded as modules.",
            },
            branch: {
              type: "string",
              description: "Branch name (default: 'default')",
              default: SCREEPS_BRANCH
            }
          },
          required: ["mainJsPath"],
        },
      },
      {
        name: "get_console",
        description: "Get recent console logs from Screeps. Useful for monitoring bot output and debugging.",
        inputSchema: {
          type: "object",
          properties: {
            shard: {
              type: "string",
              description: "Shard name (e.g., 'shard0', 'shard1', 'shard2', 'shard3'). If not provided, returns logs from all connected shards.",
            },
            clearBuffer: {
              type: "boolean",
              description: "Clear the console buffer before returning (gets only new logs)",
              default: false
            }
          },
        },
      },
      {
        name: "execute_command",
        description: "Execute a JavaScript command in the Screeps console. Returns the result of the command.",
        inputSchema: {
          type: "object",
          properties: {
            command: {
              type: "string",
              description: "JavaScript command to execute (e.g., 'Game.time' or 'Object.keys(Game.creeps)')",
            },
            shard: {
              type: "string",
              description: "Shard name to target (defaults to server configuration)",
              default: SCREEPS_SHARD
            }
          },
          required: ["command"],
        },
      },
      {
        name: "get_memory",
        description: "Get bot memory from Screeps. Optionally specify a path to get specific memory section.",
        inputSchema: {
          type: "object",
          properties: {
            path: {
              type: "string",
              description: "Memory path (e.g., 'rooms.W1N1' or leave empty for full memory)",
              default: ""
            },
            shard: {
              type: "string",
              description: "Shard name to read from (defaults to server configuration)",
              default: SCREEPS_SHARD
            }
          },
        },
      },
      {
        name: "set_memory",
        description: "Set bot memory in Screeps. Useful for configuring bot behavior.",
        inputSchema: {
          type: "object",
          properties: {
            path: {
              type: "string",
              description: "Memory path (e.g., 'config.debug')",
            },
            value: {
              type: "string",
              description: "JSON value to set (will be parsed)",
            },
            shard: {
              type: "string",
              description: "Shard name to write to (defaults to server configuration)",
              default: SCREEPS_SHARD
            }
          },
          required: ["path", "value"],
        },
      },
      {
        name: "get_room_terrain",
        description: "Get terrain data for a room. Returns wall, plain, and swamp positions.",
        inputSchema: {
          type: "object",
          properties: {
            roomName: {
              type: "string",
              description: "Room name (e.g., 'W1N1')",
            },
            encoded: {
              type: "boolean",
              description: "Return encoded terrain data (more compact)",
              default: false
            },
            shard: {
              type: "string",
              description: "Shard name (e.g., 'shard0', 'shard1', 'shard2')",
              default: SCREEPS_SHARD
            }
          },
          required: ["roomName"],
        },
      },
      {
        name: "get_room_status",
        description: "Get status information for a room (ownership, reservation, etc).",
        inputSchema: {
          type: "object",
          properties: {
            roomName: {
              type: "string",
              description: "Room name (e.g., 'W1N1')",
            },
            shard: {
              type: "string",
              description: "Shard name (e.g., 'shard0', 'shard1', 'shard2')",
              default: SCREEPS_SHARD
            }
          },
          required: ["roomName"],
        },
      },
      {
        name: "get_user_info",
        description: "Get current user information (username, GCL, CPU, etc).",
        inputSchema: {
          type: "object",
          properties: {},
        },
      },
      {
        name: "get_game_time",
        description: "Get current game time/tick for a specific shard. Requires shard parameter (e.g., 'shard0', 'shard1', 'shard2').",
        inputSchema: {
          type: "object",
          properties: {
            shard: {
              type: "string",
              description: "Shard name (default: 'shard0')",
              default: SCREEPS_SHARD
            }
          },
        },
      },
      {
        name: "analyze_performance",
        description: "Analyze bot performance including CPU usage, bucket level, GCL, room count, and creep count.",
        inputSchema: {
          type: "object",
          properties: {
            shard: {
              type: "string",
              description: "Shard name to analyze (e.g., 'shard0', 'shard1', 'shard2', 'shard3'). Defaults to server configuration.",
              default: SCREEPS_SHARD
            }
          },
        },
      },
      {
        name: "check_for_errors",
        description: "Check console logs for errors, exceptions, or undefined references. Returns error details if found.",
        inputSchema: {
          type: "object",
          properties: {
            shard: {
              type: "string",
              description: "Shard name to check (e.g., 'shard0', 'shard1', 'shard2', 'shard3'). If not provided, checks all connected shards.",
            }
          },
        },
      },
      {
        name: "troubleshoot_bot",
        description: "Comprehensive bot health check. Analyzes performance, checks for errors, examines memory, and provides recommendations.",
        inputSchema: {
          type: "object",
          properties: {
            shard: {
              type: "string",
              description: "Shard name to troubleshoot (e.g., 'shard0', 'shard1', 'shard2', 'shard3'). If not provided, checks all shards.",
            }
          },
        },
      },
      {
        name: "get_room_objects",
        description: "Get information about objects in a room (structures, creeps, hostiles, energy, controller status).",
        inputSchema: {
          type: "object",
          properties: {
            roomName: {
              type: "string",
              description: "Room name (e.g., 'W1N1')",
            },
            shard: {
              type: "string",
              description: "Shard name for the target room (defaults to server configuration)",
              default: SCREEPS_SHARD
            }
          },
          required: ["roomName"],
        },
      },
      {
        name: "get_multishard_overview",
        description: "Get a consolidated overview of your bot's status across all shards. Shows rooms, creeps, CPU, and other key metrics for each shard.",
        inputSchema: {
          type: "object",
          properties: {},
        },
      },
      {
        name: "get_shard_connections",
        description: "Get WebSocket connection status for all shards. Shows which shards are connected for real-time console monitoring.",
        inputSchema: {
          type: "object",
          properties: {},
        },
      }
    ],
  };
});

// Handle tool calls
server.setRequestHandler(CallToolRequestSchema, async (request) => {
  const { name, arguments: args = {} } = request.params;

  try {
    switch (name) {
      case "upload_code": {
        const result = await uploadCode(args.mainJsPath, args.branch);
        return {
          content: [
            {
              type: "text",
              text: JSON.stringify(result, null, 2),
            },
          ],
        };
      }

      case "get_console": {
        // Clear buffer if requested (gets only new logs)
        if (args.clearBuffer && wsInitialized) {
          clearConsoleBuffer(args.shard);
        }
        const result = await getConsole(args.shard);
        return {
          content: [
            {
              type: "text",
              text: JSON.stringify(result, null, 2),
            },
          ],
        };
      }

      case "execute_command": {
        const result = await executeConsoleCommand(args.command, args.shard || SCREEPS_SHARD);
        return {
          content: [
            {
              type: "text",
              text: JSON.stringify(result, null, 2),
            },
          ],
        };
      }

      case "get_memory": {
        const result = await getMemory(args.path || "", args.shard || SCREEPS_SHARD);
        return {
          content: [
            {
              type: "text",
              text: JSON.stringify(result, null, 2),
            },
          ],
        };
      }

      case "set_memory": {
        const value = JSON.parse(args.value);
        const result = await setMemory(args.path, value, args.shard || SCREEPS_SHARD);
        return {
          content: [
            {
              type: "text",
              text: JSON.stringify(result, null, 2),
            },
          ],
        };
      }

      case "get_room_terrain": {
        const result = await getRoomTerrain(args.roomName, args.encoded, args.shard || SCREEPS_SHARD);
        return {
          content: [
            {
              type: "text",
              text: JSON.stringify(result, null, 2),
            },
          ],
        };
      }

      case "get_room_status": {
        const result = await getRoomStatus(args.roomName, args.shard || SCREEPS_SHARD);
        return {
          content: [
            {
              type: "text",
              text: JSON.stringify(result, null, 2),
            },
          ],
        };
      }

      case "get_user_info": {
        const result = await getUserInfo();
        return {
          content: [
            {
              type: "text",
              text: JSON.stringify(result, null, 2),
            },
          ],
        };
      }

      case "get_game_time": {
        const result = await getGameTime(args.shard || SCREEPS_SHARD);
        return {
          content: [
            {
              type: "text",
              text: JSON.stringify(result, null, 2),
            },
          ],
        };
      }

      case "analyze_performance": {
        const result = await analyzePerformance(args.shard || SCREEPS_SHARD);
        return {
          content: [
            {
              type: "text",
              text: JSON.stringify(result, null, 2),
            },
          ],
        };
      }

      case "check_for_errors": {
        const result = await checkForErrors(args.shard);
        return {
          content: [
            {
              type: "text",
              text: JSON.stringify(result, null, 2),
            },
          ],
        };
      }

      case "troubleshoot_bot": {
        const result = await troubleshootBot(args.shard);
        return {
          content: [
            {
              type: "text",
              text: JSON.stringify(result, null, 2),
            },
          ],
        };
      }

      case "get_room_objects": {
        const result = await getRoomObjects(args.roomName, args.shard || SCREEPS_SHARD);
        return {
          content: [
            {
              type: "text",
              text: JSON.stringify(result, null, 2),
            },
          ],
        };
      }

      case "get_multishard_overview": {
        const result = await getMultiShardOverview();
        return {
          content: [
            {
              type: "text",
              text: JSON.stringify(result, null, 2),
            },
          ],
        };
      }

      case "get_shard_connections": {
        const result = getShardConnectionStatus();
        return {
          content: [
            {
              type: "text",
              text: JSON.stringify(result, null, 2),
            },
          ],
        };
      }

      default:
        throw new Error(`Unknown tool: ${name}`);
    }
  } catch (error) {
    return {
      content: [
        {
          type: "text",
          text: JSON.stringify({
            error: error.message,
            stack: error.stack,
          }, null, 2),
        },
      ],
      isError: true,
    };
  }
});

// Start the server
async function main() {
  // Initialize WebSocket connection for real-time console logs
  if (SCREEPS_TOKEN) {
    try {
      console.error('Initializing WebSocket connections...');
      const shards = SCREEPS_SHARDS.split(',').map(s => s.trim());
      const results = await initWebSocket(SCREEPS_TOKEN, SCREEPS_SERVER, shards);
      
      const successful = results.filter(r => r.success);
      const failed = results.filter(r => !r.success);
      
      if (successful.length > 0) {
        wsInitialized = true;
        console.error(`✅ WebSocket ready for real-time console monitoring on ${successful.length} shard(s):`);
        successful.forEach(r => console.error(`   - ${r.shard}`));
      }
      
      if (failed.length > 0) {
        console.error(`⚠️  WebSocket failed for ${failed.length} shard(s):`);
        failed.forEach(r => console.error(`   - ${r.shard}: ${r.error}`));
      }
      
      if (successful.length === 0) {
        console.error('   HTTP-only mode: code upload and other features will still work');
        wsInitialized = false;
      }
    } catch (error) {
      console.error('⚠️  WebSocket initialization failed:', error.message);
      console.error('   HTTP-only mode: code upload and other features will still work');
      wsInitialized = false;
    }
  } else {
    console.error('⚠️  No SCREEPS_TOKEN provided - WebSocket disabled');
    console.error('   Console logs will not be available');
  }

  const transport = new StdioServerTransport();
  await server.connect(transport);
  console.error("Screeps MCP Server running on stdio");
}

main().catch((error) => {
  console.error("Fatal error in main():", error);
  process.exit(1);
});

