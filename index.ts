#!/usr/bin/env node
/*
 * Copyright 2025 Monadical
 *
 * Licensed under the Apache License, Version 2.0 (the "License");
 * you may not use this file except in compliance with the License.
 * You may obtain a copy of the License at
 *
 *     http://www.apache.org/licenses/LICENSE-2.0
 *
 * Unless required by applicable law or agreed to in writing, software
 * distributed under the License is distributed on an "AS IS" BASIS,
 * WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
 * See the License for the specific language governing permissions and
 * limitations under the License.
 */

import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import {
  CallToolRequest,
  CallToolRequestSchema,
  ListToolsRequestSchema,
  Tool,
} from "@modelcontextprotocol/sdk/types.js";
import zulipInit from "zulip-js";
import fetch from "node-fetch";
import { writeFile, mkdir } from "node:fs/promises";
import { join, basename } from "node:path";
import { tmpdir } from "node:os";

// Type definitions for tool arguments
interface ListChannelsArgs {
  include_private?: boolean;
  include_web_public?: boolean;
  include_subscribed?: boolean;
}

interface PostMessageArgs {
  channel_name: string;
  topic: string;
  content: string;
}

interface SendDirectMessageArgs {
  recipients: string[];
  content: string;
}

interface AddReactionArgs {
  message_id: number;
  emoji_name: string;
}

interface GetChannelHistoryArgs {
  channel_name: string;
  topic: string;
  limit?: number;
  anchor?: string;
}

interface GetDirectMessagesArgs {
  users?: string[];
  limit?: number;
  anchor?: string;
}

interface DownloadAttachmentArgs {
  file_path: string;
  output_dir?: string;
}

interface GetTopicsArgs {
  channel_id: number;
}

interface SubscribeToChannelArgs {
  channel_name: string;
}

// Tool definitions
const listChannelsTool: Tool = {
  name: "zulip_list_channels",
  description: "List available channels (streams) in the Zulip organization",
  inputSchema: {
    type: "object",
    properties: {
      include_private: {
        type: "boolean",
        description: "Whether to include private streams",
        default: false,
      },
      include_web_public: {
        type: "boolean",
        description: "Whether to include web-public streams",
        default: true,
      },
      include_subscribed: {
        type: "boolean",
        description: "Whether to include streams the bot is subscribed to",
        default: true,
      },
    },
  },
};

const postMessageTool: Tool = {
  name: "zulip_post_message",
  description: "Post a new message to a Zulip channel (stream)",
  inputSchema: {
    type: "object",
    properties: {
      channel_name: {
        type: "string",
        description: "The name of the stream to post to",
      },
      topic: {
        type: "string",
        description: "The topic within the stream",
      },
      content: {
        type: "string",
        description: "The message content to post",
      },
    },
    required: ["channel_name", "topic", "content"],
  },
};

const sendDirectMessageTool: Tool = {
  name: "zulip_send_direct_message",
  description: "Send a direct message to one or more users",
  inputSchema: {
    type: "object",
    properties: {
      recipients: {
        type: "array",
        items: {
          type: "string",
        },
        description: "Email addresses or user IDs of recipients",
      },
      content: {
        type: "string",
        description: "The message content to send",
      },
    },
    required: ["recipients", "content"],
  },
};

const addReactionTool: Tool = {
  name: "zulip_add_reaction",
  description: "Add an emoji reaction to a message",
  inputSchema: {
    type: "object",
    properties: {
      message_id: {
        type: "number",
        description: "The ID of the message to react to",
      },
      emoji_name: {
        type: "string",
        description: "Emoji name without colons",
      },
    },
    required: ["message_id", "emoji_name"],
  },
};

const getChannelHistoryTool: Tool = {
  name: "zulip_get_channel_history",
  description: "Get recent messages from a channel (stream) and topic",
  inputSchema: {
    type: "object",
    properties: {
      channel_name: {
        type: "string",
        description: "The name of the stream",
      },
      topic: {
        type: "string",
        description: "The topic name",
      },
      limit: {
        type: "number",
        description: "Number of messages to retrieve (default 20)",
        default: 20,
      },
      anchor: {
        type: "string",
        description: "Message ID to start from (default 'newest')",
        default: "newest",
      },
    },
    required: ["channel_name", "topic"],
  },
};

const getDirectMessagesTool: Tool = {
  name: "zulip_get_direct_messages",
  description:
    "Get recent direct (private) messages. Optionally filter to a conversation with one or more specific users; omit users to retrieve all direct messages.",
  inputSchema: {
    type: "object",
    properties: {
      users: {
        type: "array",
        items: {
          type: "string",
        },
        description:
          "Email addresses or user IDs of the other participant(s) in the direct message conversation. Omit to retrieve all direct messages.",
      },
      limit: {
        type: "number",
        description: "Number of messages to retrieve (default 20)",
        default: 20,
      },
      anchor: {
        type: "string",
        description: "Message ID to start from (default 'newest')",
        default: "newest",
      },
    },
  },
};

const getTopicsTool: Tool = {
  name: "zulip_get_topics",
  description: "Get topics in a channel (stream)",
  inputSchema: {
    type: "object",
    properties: {
      channel_id: {
        type: "number",
        description: "The ID of the stream",
      },
    },
    required: ["channel_id"],
  },
};

const subscribeToChannelTool: Tool = {
  name: "zulip_subscribe_to_channel",
  description: "Subscribe the bot to a channel (stream)",
  inputSchema: {
    type: "object",
    properties: {
      channel_name: {
        type: "string",
        description: "The name of the stream to subscribe to",
      },
    },
    required: ["channel_name"],
  },
};

const getUsersTool: Tool = {
  name: "zulip_get_users",
  description: "Get list of users in the Zulip organization",
  inputSchema: {
    type: "object",
    properties: {},
  },
};

const downloadAttachmentTool: Tool = {
  name: "zulip_download_attachment",
  description:
    "Download a file attachment from a Zulip message to local disk, using the configured API credentials. Pass the upload path or URL exactly as it appears in the message content (e.g. '/user_uploads/2/ab/xYz/report.pdf').",
  inputSchema: {
    type: "object",
    properties: {
      file_path: {
        type: "string",
        description:
          "The attachment path or URL from the message content. Accepts a relative path like '/user_uploads/...' or a full https URL.",
      },
      output_dir: {
        type: "string",
        description:
          "Directory to save the downloaded file into. Defaults to the ZULIP_DOWNLOAD_DIR env var, or the system temp directory.",
      },
    },
    required: ["file_path"],
  },
};

class ZulipClient {
  private client: any;
  private email: string;
  private apiKey: string;
  private baseUrl: string;

  constructor(config: any) {
    this.email = config.username;
    this.apiKey = config.apiKey;
    // Normalize the realm to a base origin (strip any trailing /api or slash)
    // so we can build absolute upload URLs from relative message paths.
    this.baseUrl = String(config.realm).replace(/\/+$/, "").replace(/\/api$/, "");
    this.initClient(config);
  }
  
  private async initClient(config: any) {
    try {
      this.client = await zulipInit(config);
    } catch (error) {
      console.error("Error initializing Zulip client:", error);
      throw error;
    }
  }

  async getStreams(includePrivate = false, includeWebPublic = true, includeSubscribed = true) {
    try {
      const params: any = {};
      
      if (includePrivate) {
        params.include_private = true;
      }
      
      if (!includeWebPublic) {
        params.include_web_public = false;
      }
      
      if (!includeSubscribed) {
        params.include_subscribed = false;
      }
      
      return await this.client.streams.retrieve(params);
    } catch (error) {
      console.error("Error getting streams:", error);
      throw error;
    }
  }

  async sendStreamMessage(streamName: string, topic: string, content: string) {
    try {
      const params = {
        to: streamName,
        type: "stream",
        topic: topic,
        content: content,
      };
      
      return await this.client.messages.send(params);
    } catch (error) {
      console.error("Error sending stream message:", error);
      throw error;
    }
  }

  async sendDirectMessage(recipients: string[], content: string) {
    try {
      const params = {
        to: recipients,
        type: "private",
        content: content,
      };
      
      return await this.client.messages.send(params);
    } catch (error) {
      console.error("Error sending direct message:", error);
      throw error;
    }
  }

  async addReaction(messageId: number, emojiName: string) {
    try {
      return await this.client.reactions.add({
        message_id: messageId,
        emoji_name: emojiName,
      });
    } catch (error) {
      console.error("Error adding reaction:", error);
      throw error;
    }
  }

  async getMessages(streamName: string, topic: string, limit = 20, anchor = "newest") {
    try {
      // First, need to find the stream ID
      const streamsResponse = await this.getStreams(true, true, true);
      const stream = streamsResponse.streams.find((s: any) => s.name === streamName);
      
      if (!stream) {
        throw new Error(`Stream "${streamName}" not found`);
      }
      
      // Construct narrow to filter by stream and topic
      const narrow = [
        { operator: "stream", operand: streamName },
        { operator: "topic", operand: topic },
      ];
      
      const params = {
        // zulip-js JSON-stringifies the narrow itself, so pass the array as-is.
        narrow: narrow,
        num_before: Math.floor(limit / 2),
        num_after: Math.floor(limit / 2),
        anchor: anchor,
      };
      
      return await this.client.messages.retrieve(params);
    } catch (error) {
      console.error("Error getting messages:", error);
      throw error;
    }
  }

  // Resolve a mix of numeric user IDs and email addresses to integer user IDs.
  // Zulip's "dm" narrow operator requires integer user IDs in its operand.
  private async resolveUserIds(users: string[]): Promise<number[]> {
    const needsLookup = users.some((u) => !/^\d+$/.test(u.trim()));
    let membersByEmail: Map<string, number> | undefined;

    if (needsLookup) {
      const usersResponse = await this.getUsers();
      membersByEmail = new Map(
        (usersResponse.members || []).map((m: any) => [
          String(m.email).toLowerCase(),
          m.user_id,
        ])
      );
    }

    return users.map((raw) => {
      const u = raw.trim();
      if (/^\d+$/.test(u)) {
        return parseInt(u, 10);
      }
      const id = membersByEmail?.get(u.toLowerCase());
      if (id === undefined) {
        throw new Error(`Could not resolve user "${raw}" to a Zulip user ID`);
      }
      return id;
    });
  }

  async getDirectMessages(users?: string[], limit = 20, anchor = "newest") {
    try {
      // Narrow to direct messages. If specific users are provided, scope to
      // that conversation; otherwise return all direct messages.
      const narrow =
        users && users.length > 0
          ? [{ operator: "dm", operand: await this.resolveUserIds(users) }]
          : [{ operator: "is", operand: "dm" }];

      const params = {
        // zulip-js JSON-stringifies the narrow itself, so pass the array as-is.
        narrow: narrow,
        num_before: limit,
        num_after: 0,
        anchor: anchor,
      };

      return await this.client.messages.retrieve(params);
    } catch (error) {
      console.error("Error getting direct messages:", error);
      throw error;
    }
  }

  async getTopics(streamId: number) {
    try {
      return await this.client.streams.topics.retrieve({ stream_id: streamId });
    } catch (error) {
      console.error("Error getting topics:", error);
      throw error;
    }
  }

  async subscribeToStream(streamName: string) {
    try {
      const subscriptions = [{ name: streamName }];
      return await this.client.streams.subscribe({ subscriptions: JSON.stringify(subscriptions) });
    } catch (error) {
      console.error("Error subscribing to stream:", error);
      throw error;
    }
  }

  async getUsers() {
    try {
      return await this.client.users.retrieve();
    } catch (error) {
      console.error("Error getting users:", error);
      throw error;
    }
  }

  async downloadAttachment(filePath: string, outputDir?: string) {
    try {
      // Build an absolute URL. Accept either a full URL or a realm-relative
      // upload path (e.g. "/user_uploads/...") as found in message content.
      const url = /^https?:\/\//i.test(filePath)
        ? filePath
        : `${this.baseUrl}/${filePath.replace(/^\/+/, "")}`;

      // Zulip's /user_uploads endpoint requires the same API auth as the
      // REST API: HTTP Basic with email:apiKey.
      const auth = Buffer.from(`${this.email}:${this.apiKey}`).toString(
        "base64"
      );

      const response = await fetch(url, {
        headers: { Authorization: `Basic ${auth}` },
        redirect: "follow",
      });

      if (!response.ok) {
        throw new Error(
          `Failed to download attachment (HTTP ${response.status} ${response.statusText}) from ${url}`
        );
      }

      const arrayBuffer = await response.arrayBuffer();
      const buffer = Buffer.from(arrayBuffer);

      const dir =
        outputDir || process.env.ZULIP_DOWNLOAD_DIR || tmpdir();
      await mkdir(dir, { recursive: true });

      // Derive a safe filename from the URL path's last segment.
      const rawName = decodeURIComponent(
        basename(new URL(url).pathname) || "attachment"
      );
      const safeName = rawName.replace(/[/\\]/g, "_") || "attachment";
      const savedPath = join(dir, safeName);

      await writeFile(savedPath, buffer);

      return {
        saved_path: savedPath,
        filename: safeName,
        content_type:
          response.headers.get("content-type") || "application/octet-stream",
        size_bytes: buffer.length,
        source_url: url,
      };
    } catch (error) {
      console.error("Error downloading attachment:", error);
      throw error;
    }
  }
}

async function main() {
  const zulipEmail = process.env.ZULIP_EMAIL;
  const zulipApiKey = process.env.ZULIP_API_KEY;
  const zulipUrl = process.env.ZULIP_URL;

  if (!zulipEmail || !zulipApiKey || !zulipUrl) {
    console.error(
      "Please set ZULIP_EMAIL, ZULIP_API_KEY, and ZULIP_URL environment variables"
    );
    process.exit(1);
  }

  console.error("Starting Zulip MCP Server...");
  const server = new Server(
    {
      name: "Zulip MCP Server",
      version: "0.1.0",
    },
    {
      capabilities: {
        tools: {},
      },
    }
  );

  const zulipConfig = {
    username: zulipEmail,
    apiKey: zulipApiKey,
    realm: zulipUrl
  };
  
  const zulipClient = new ZulipClient(zulipConfig);

  server.setRequestHandler(
    CallToolRequestSchema,
    async (request: CallToolRequest) => {
      console.error("Received CallToolRequest:", request);
      try {
        if (!request.params.arguments) {
          throw new Error("No arguments provided");
        }

        switch (request.params.name) {
          case "zulip_list_channels": {
            const args = request.params.arguments as unknown as ListChannelsArgs;
            const response = await zulipClient.getStreams(
              args.include_private,
              args.include_web_public,
              args.include_subscribed
            );
            return {
              content: [{ type: "text", text: JSON.stringify(response) }],
            };
          }

          case "zulip_post_message": {
            const args = request.params.arguments as unknown as PostMessageArgs;
            if (!args.channel_name || !args.topic || !args.content) {
              throw new Error(
                "Missing required arguments: channel_name, topic, and content"
              );
            }
            const response = await zulipClient.sendStreamMessage(
              args.channel_name,
              args.topic,
              args.content
            );
            return {
              content: [{ type: "text", text: JSON.stringify(response) }],
            };
          }

          case "zulip_send_direct_message": {
            const args = request.params.arguments as unknown as SendDirectMessageArgs;
            if (!args.recipients || !args.content) {
              throw new Error(
                "Missing required arguments: recipients and content"
              );
            }
            const response = await zulipClient.sendDirectMessage(
              args.recipients,
              args.content
            );
            return {
              content: [{ type: "text", text: JSON.stringify(response) }],
            };
          }

          case "zulip_add_reaction": {
            const args = request.params.arguments as unknown as AddReactionArgs;
            if (args.message_id === undefined || !args.emoji_name) {
              throw new Error(
                "Missing required arguments: message_id and emoji_name"
              );
            }
            const response = await zulipClient.addReaction(
              args.message_id,
              args.emoji_name
            );
            return {
              content: [{ type: "text", text: JSON.stringify(response) }],
            };
          }

          case "zulip_get_channel_history": {
            const args = request.params.arguments as unknown as GetChannelHistoryArgs;
            if (!args.channel_name || !args.topic) {
              throw new Error(
                "Missing required arguments: channel_name and topic"
              );
            }
            const response = await zulipClient.getMessages(
              args.channel_name,
              args.topic,
              args.limit,
              args.anchor
            );
            return {
              content: [{ type: "text", text: JSON.stringify(response) }],
            };
          }

          case "zulip_get_direct_messages": {
            const args = request.params.arguments as unknown as GetDirectMessagesArgs;
            const response = await zulipClient.getDirectMessages(
              args.users,
              args.limit,
              args.anchor
            );
            return {
              content: [{ type: "text", text: JSON.stringify(response) }],
            };
          }

          case "zulip_get_topics": {
            const args = request.params.arguments as unknown as GetTopicsArgs;
            if (args.channel_id === undefined) {
              throw new Error("Missing required argument: channel_id");
            }
            const response = await zulipClient.getTopics(args.channel_id);
            return {
              content: [{ type: "text", text: JSON.stringify(response) }],
            };
          }

          case "zulip_subscribe_to_channel": {
            const args = request.params.arguments as unknown as SubscribeToChannelArgs;
            if (!args.channel_name) {
              throw new Error("Missing required argument: channel_name");
            }
            const response = await zulipClient.subscribeToStream(args.channel_name);
            return {
              content: [{ type: "text", text: JSON.stringify(response) }],
            };
          }

          case "zulip_get_users": {
            const response = await zulipClient.getUsers();
            return {
              content: [{ type: "text", text: JSON.stringify(response) }],
            };
          }

          case "zulip_download_attachment": {
            const args = request.params.arguments as unknown as DownloadAttachmentArgs;
            if (!args.file_path) {
              throw new Error("Missing required argument: file_path");
            }
            const response = await zulipClient.downloadAttachment(
              args.file_path,
              args.output_dir
            );
            return {
              content: [{ type: "text", text: JSON.stringify(response) }],
            };
          }

          default:
            throw new Error(`Unknown tool: ${request.params.name}`);
        }
      } catch (error) {
        console.error("Error executing tool:", error);
        return {
          content: [
            {
              type: "text",
              text: JSON.stringify({
                error: error instanceof Error ? error.message : String(error),
              }),
            },
          ],
        };
      }
    }
  );

  server.setRequestHandler(ListToolsRequestSchema, async () => {
    console.error("Received ListToolsRequest");
    return {
      tools: [
        listChannelsTool,
        postMessageTool,
        sendDirectMessageTool,
        addReactionTool,
        getChannelHistoryTool,
        getDirectMessagesTool,
        getTopicsTool,
        subscribeToChannelTool,
        getUsersTool,
        downloadAttachmentTool,
      ],
    };
  });

  const transport = new StdioServerTransport();
  console.error("Connecting server to transport...");
  await server.connect(transport);

  console.error("Zulip MCP Server running on stdio");
}

main().catch((error) => {
  console.error("Fatal error in main():", error);
  process.exit(1);
});