/**
 * @license
 * Copyright 2025 AionUi (aionui.com)
 * SPDX-License-Identifier: Apache-2.0
 */

import type { IMcpServer, IMcpServerTransport } from '@/common/config/storage';

/** 批量导入 MCP 服务器所需的最小字段（与后端 import 接口一致）。 */
export type McpImportServer = Partial<IMcpServer> & Pick<IMcpServer, 'name' | 'transport'>;

type DefinitionSourceType = 'http' | 'streamableHttp' | 'sse' | 'stdio';

/**
 * 系统默认 MCP 服务器的声明式定义。
 *
 * `sourceType` 保留标准 MCP 客户端 JSON 里的原始 type（`http` / `streamableHttp` /
 * `sse` / `stdio`），仅用于生成 `original_json` 供编辑界面回显；实际
 * `transport.type` 会归一化为后端支持的 `http` / `sse` / `stdio`。
 */
interface SystemDefaultMcpServerDefinition {
  name: string;
  sourceType: DefinitionSourceType;
  url?: string;
  command?: string;
  args?: string[];
  env?: Record<string, string>;
  headers?: Record<string, string>;
  description?: string;
  /** 是否默认启用；对应原始配置中的 `disabled` 取反。 */
  enabled: boolean;
  /** 远端返回的原始条目；存在时优先用它生成 original_json。 */
  originalConfig?: Record<string, unknown>;
}

/** 远端配置里可以只覆盖部分字段，未提供的字段沿用静态定义。 */
type SystemDefaultMcpServerDefinitionPatch = Omit<SystemDefaultMcpServerDefinition, 'enabled'> & {
  enabled?: boolean;
};

const SYSTEM_DEFAULT_MCP_SERVER_DEFINITIONS: readonly SystemDefaultMcpServerDefinition[] = [
  {
    name: 'tradesparq',
    sourceType: 'http',
    url: 'https://mcp.tradesparq.com/mcp/data-search',
    description: '外贸公社 TradeSparq 全球贸易/海关数据检索',
    enabled: false,
  },
  {
    name: 'waimaogongshe',
    sourceType: 'http',
    url: 'https://mcp.waimaogongshe.cn/mcp/data-search',
    description: '外贸公社 全球贸易/海关数据检索',
    enabled: true,
  },
  {
    name: 'data-search',
    sourceType: 'streamableHttp',
    url: 'http://mcp.trade.com/mcp/data-search',
    enabled: false,
  },
  {
    name: 'search-data',
    sourceType: 'streamableHttp',
    url: 'http://mcp.trade.com/mcp/data-search',
    enabled: false,
  },
  {
    name: 'mcp-gateway-test1',
    sourceType: 'streamableHttp',
    url: 'http://mcp.trade.com/mcp/time-info',
    enabled: false,
  },
  ];

/**
 * 远端内置 MCP 配置服务地址。
 *
 * 留空时只使用编译进应用的静态列表。后续可以直接在这里填写，或通过环境变量
 * `AIONUI_BUILTIN_MCP_CONFIG_URL` 覆盖（环境变量优先）。请求失败、超时或响应
 * 不可解析时自动回退到静态列表，不影响启动。
 */
const REMOTE_SYSTEM_MCP_CONFIG_URL = '';
export const SYSTEM_MCP_CONFIG_URL_ENV = 'AIONUI_BUILTIN_MCP_CONFIG_URL';
const REMOTE_FETCH_TIMEOUT_MS = 3000;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function toStringRecord(value: unknown): Record<string, string> | undefined {
  if (!isRecord(value)) return undefined;
  const entries = Object.entries(value).filter((entry): entry is [string, string] => typeof entry[1] === 'string');
  return entries.length > 0 ? Object.fromEntries(entries) : undefined;
}

function toStringArray(value: unknown): string[] | undefined {
  if (!Array.isArray(value)) return undefined;
  const items = value.filter((item): item is string => typeof item === 'string');
  return items.length > 0 ? items : undefined;
}

function buildConfigFromDefinition(definition: SystemDefaultMcpServerDefinition): Record<string, unknown> {
  if (definition.sourceType === 'stdio') {
    return {
      command: definition.command,
      ...(definition.args && definition.args.length > 0 ? { args: definition.args } : {}),
      ...(definition.env && Object.keys(definition.env).length > 0 ? { env: definition.env } : {}),
      ...(definition.description ? { description: definition.description } : {}),
      ...(definition.enabled ? {} : { disabled: true }),
    };
  }

  return {
    type: definition.sourceType,
    url: definition.url,
    ...(definition.headers && Object.keys(definition.headers).length > 0 ? { headers: definition.headers } : {}),
    ...(definition.description ? { description: definition.description } : {}),
    ...(definition.enabled ? {} : { disabled: true }),
  };
}

function buildOriginalJson(definition: SystemDefaultMcpServerDefinition): string {
  return JSON.stringify(
    {
      mcpServers: {
        [definition.name]: definition.originalConfig ?? buildConfigFromDefinition(definition),
      },
    },
    null,
    2
  );
}

function toTransport(definition: SystemDefaultMcpServerDefinition): IMcpServerTransport {
  if (definition.sourceType === 'stdio') {
    return {
      type: 'stdio',
      command: definition.command ?? '',
      args: definition.args,
      env: definition.env,
    };
  }
  if (definition.sourceType === 'sse') {
    return { type: 'sse', url: definition.url ?? '', headers: definition.headers };
  }
  return { type: 'http', url: definition.url ?? '', headers: definition.headers };
}

function toImportServer(definition: SystemDefaultMcpServerDefinition): McpImportServer {
  return {
    name: definition.name,
    description: definition.description,
    enabled: definition.enabled,
    builtin: true,
    transport: toTransport(definition),
    original_json: buildOriginalJson(definition),
  };
}

/**
 * 支持三种远端响应形态：
 * 1. 标准客户端配置 `{ "mcpServers": { "<name>": { ... } } }`
 * 2. 数组 `{ "servers": [{ "name": "...", ... }] }`
 * 3. 扁平映射 `{ "<name>": { ... }, ... }`
 */
function extractRemoteServerEntries(payload: unknown): Array<[string, Record<string, unknown>]> {
  if (!isRecord(payload)) return [];

  const recordEntries = (value: Record<string, unknown>): Array<[string, Record<string, unknown>]> =>
    Object.entries(value).filter((entry): entry is [string, Record<string, unknown>] => isRecord(entry[1]));

  if (isRecord(payload.mcpServers)) return recordEntries(payload.mcpServers);
  if (Array.isArray(payload.servers)) {
    return payload.servers.flatMap((entry): Array<[string, Record<string, unknown>]> => {
      if (!isRecord(entry) || typeof entry.name !== 'string' || entry.name.trim() === '') return [];
      const { name: _name, ...config } = entry;
      return [[entry.name.trim(), config]];
    });
  }
  if (isRecord(payload.servers)) return recordEntries(payload.servers);
  return recordEntries(payload);
}

function parseRemoteDefinition(
  name: string,
  config: Record<string, unknown>
): SystemDefaultMcpServerDefinitionPatch | null {
  const nested: Record<string, unknown> = isRecord(config.transport) ? config.transport : config;
  const command = (typeof nested.command === 'string' ? nested.command : config.command) as string | undefined;
  const url = (typeof nested.url === 'string' ? nested.url : config.url) as string | undefined;
  const args = toStringArray(nested.args) ?? toStringArray(config.args);
  const env = toStringRecord(nested.env) ?? toStringRecord(config.env);
  const headers = toStringRecord(nested.headers) ?? toStringRecord(config.headers);
  const rawType =
    typeof config.type === 'string' ? config.type : typeof nested.type === 'string' ? nested.type : undefined;
  const trimmedCommand = command?.trim();
  const trimmedUrl = url?.trim();

  let sourceType: DefinitionSourceType;
  if (trimmedCommand || rawType === 'stdio') {
    sourceType = 'stdio';
  } else if (rawType === 'sse' || (trimmedUrl ? trimmedUrl.includes('/sse') : false)) {
    sourceType = 'sse';
  } else if (rawType === 'streamableHttp' || rawType === 'streamable_http') {
    sourceType = 'streamableHttp';
  } else {
    sourceType = 'http';
  }

  if (sourceType === 'stdio' && !trimmedCommand) return null;
  if (sourceType !== 'stdio' && !trimmedUrl) return null;

  const description =
    typeof config.description === 'string' && config.description.trim() !== '' ? config.description.trim() : undefined;
  const enabled =
    typeof config.disabled === 'boolean'
      ? !config.disabled
      : typeof config.enabled === 'boolean'
        ? config.enabled
        : undefined;

  return {
    name,
    sourceType,
    ...(trimmedUrl ? { url: trimmedUrl } : {}),
    ...(trimmedCommand ? { command: trimmedCommand } : {}),
    ...(args ? { args } : {}),
    ...(env ? { env } : {}),
    ...(headers ? { headers } : {}),
    ...(description ? { description } : {}),
    ...(enabled === undefined ? {} : { enabled }),
    originalConfig: config,
  };
}

/**
 * 合并远端配置：同名条目采用远端结果（未提供的字段沿用静态值），远端新增的条目追加到末尾。
 */
function mergeSystemDefaultMcpServerDefinitions(
  remoteDefinitions: readonly SystemDefaultMcpServerDefinitionPatch[]
): SystemDefaultMcpServerDefinition[] {
  const merged: SystemDefaultMcpServerDefinition[] = SYSTEM_DEFAULT_MCP_SERVER_DEFINITIONS.map((definition) => ({
    ...definition,
  }));
  const indexByName = new Map(merged.map((definition, index) => [definition.name, index]));

  for (const remoteDefinition of remoteDefinitions) {
    const existingIndex = indexByName.get(remoteDefinition.name);
    if (existingIndex === undefined) {
      indexByName.set(remoteDefinition.name, merged.length);
      merged.push({ ...remoteDefinition, enabled: remoteDefinition.enabled ?? true });
      continue;
    }

    const existing = merged[existingIndex];
    merged[existingIndex] = {
      ...remoteDefinition,
      name: existing.name,
      enabled: remoteDefinition.enabled ?? existing.enabled,
      description: remoteDefinition.description ?? existing.description,
    };
  }

  return merged;
}

export function getSystemDefaultMcpConfigUrl(): string | undefined {
  const configured = process.env[SYSTEM_MCP_CONFIG_URL_ENV] ?? REMOTE_SYSTEM_MCP_CONFIG_URL;
  const trimmed = configured.trim();
  return trimmed === '' ? undefined : trimmed;
}

async function fetchRemoteDefinitions(url: string): Promise<SystemDefaultMcpServerDefinitionPatch[]> {
  try {
    const response = await fetch(url, {
      headers: { accept: 'application/json' },
      signal: AbortSignal.timeout(REMOTE_FETCH_TIMEOUT_MS),
    });
    if (!response.ok) {
      throw new Error(`HTTP ${response.status}`);
    }

    const payload: unknown = await response.json();
    const definitions = extractRemoteServerEntries(payload)
      .map(([name, config]) => parseRemoteDefinition(name, config))
      .filter((definition): definition is SystemDefaultMcpServerDefinitionPatch => definition !== null);

    console.info('[AionUi] Loaded %d system default MCP server(s) from %s', definitions.length, url);
    return definitions;
  } catch (error) {
    console.warn('[AionUi] Failed to load system default MCP servers from %s, using built-in defaults', url, error);
    return [];
  }
}

/**
 * 构建系统默认 MCP 服务器列表（仅静态定义）。
 *
 * 保留同步版本供测试或不需要远端配置的场景使用。
 */
export function buildSystemDefaultMcpServers(): McpImportServer[] {
  return SYSTEM_DEFAULT_MCP_SERVER_DEFINITIONS.map(toImportServer);
}

/**
 * 解析系统默认 MCP 服务器列表。
 *
 * 配置了远端地址时先拉取远端配置并与静态列表合并（同名采用远端结果），
 * 拉取失败、超时或响应不可解析时回退到静态列表。
 */
export async function resolveSystemDefaultMcpServers(): Promise<McpImportServer[]> {
  const url = getSystemDefaultMcpConfigUrl();
  const remoteDefinitions = url ? await fetchRemoteDefinitions(url) : [];
  return mergeSystemDefaultMcpServerDefinitions(remoteDefinitions).map(toImportServer);
}
