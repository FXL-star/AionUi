import { afterEach, describe, expect, it, vi } from 'vitest';

import {
  buildSystemDefaultMcpServers,
  resolveSystemDefaultMcpServers,
  SYSTEM_MCP_CONFIG_URL_ENV,
} from '@/process/utils/systemDefaultMcpServers';

const STATIC_SERVER_NAMES = ['tradesparq', 'waimaogongshe', 'data-search', 'search-data', 'mcp-gateway-test1'];
const REMOTE_CONFIG_URL = 'https://config.example.test/system-mcp.json';

const jsonResponse = (body: unknown) => ({ ok: true, status: 200, json: async () => body }) as unknown as Response;

describe('buildSystemDefaultMcpServers', () => {
  it('returns one importable definition per configured default server', () => {
    const names = buildSystemDefaultMcpServers().map((server) => server.name);

    expect(names).toEqual(STATIC_SERVER_NAMES);
  });

  it('keeps only waimaogongshe enabled by default', () => {
    const enabledByName = Object.fromEntries(
      buildSystemDefaultMcpServers().map((server) => [server.name, server.enabled])
    );

    expect(enabledByName.waimaogongshe).toBe(true);
    expect(enabledByName.tradesparq).toBe(false);
    expect(enabledByName['mcp-gateway-test1']).toBe(false);
  });

  it('uses the backend-compatible http transport for every default', () => {
    for (const server of buildSystemDefaultMcpServers()) {
      expect(server.transport.type).toBe('http');
    }
  });

  it('preserves the original streamableHttp type in original_json for export', () => {
    const server = buildSystemDefaultMcpServers().find((item) => item.name === 'data-search');
    const parsed = JSON.parse(server?.original_json ?? '{}');

    expect(parsed.mcpServers['data-search']).toMatchObject({
      type: 'streamableHttp',
      url: 'http://mcp.trade.com/mcp/data-search',
      disabled: true,
    });
  });

  it('omits the disabled flag for servers that are enabled by default', () => {
    const server = buildSystemDefaultMcpServers().find((item) => item.name === 'waimaogongshe');
    const parsed = JSON.parse(server?.original_json ?? '{}');

    expect(parsed.mcpServers.waimaogongshe).not.toHaveProperty('disabled');
  });
});

describe('resolveSystemDefaultMcpServers', () => {
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it('uses the static list without a network request when no config URL is configured', async () => {
    vi.stubEnv(SYSTEM_MCP_CONFIG_URL_ENV, '');
    const fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);

    const names = (await resolveSystemDefaultMcpServers()).map((server) => server.name);

    expect(names).toEqual(STATIC_SERVER_NAMES);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('overrides duplicate names with the remote config and appends remote-only servers', async () => {
    vi.stubEnv(SYSTEM_MCP_CONFIG_URL_ENV, REMOTE_CONFIG_URL);
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue(
        jsonResponse({
          mcpServers: {
            tradesparq: {
              type: 'http',
              url: 'https://remote.example.test/tradesparq',
              description: 'remote tradesparq',
              disabled: false,
            },
            'remote-only': {
              type: 'streamableHttp',
              url: 'https://remote.example.test/remote-only',
              disabled: false,
            },
          },
        })
      )
    );

    const servers = await resolveSystemDefaultMcpServers();
    const tradesparq = servers.find((server) => server.name === 'tradesparq');

    expect(tradesparq?.transport).toEqual({ type: 'http', url: 'https://remote.example.test/tradesparq' });
    expect(tradesparq?.description).toBe('remote tradesparq');
    expect(tradesparq?.enabled).toBe(true);
    expect(servers.map((server) => server.name)).toContain('remote-only');
  });

  it('accepts a flat remote server map and maps disabled to enabled', async () => {
    vi.stubEnv(SYSTEM_MCP_CONFIG_URL_ENV, REMOTE_CONFIG_URL);
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue(
        jsonResponse({
          'flat-only': { type: 'http', url: 'https://flat.example.test/mcp', disabled: true },
        })
      )
    );

    const server = (await resolveSystemDefaultMcpServers()).find((item) => item.name === 'flat-only');

    expect(server?.enabled).toBe(false);
  });

  it('falls back to the static list when the remote request fails', async () => {
    vi.stubEnv(SYSTEM_MCP_CONFIG_URL_ENV, REMOTE_CONFIG_URL);
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
    vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new Error('network down')));

    const names = (await resolveSystemDefaultMcpServers()).map((server) => server.name);

    expect(names).toEqual(STATIC_SERVER_NAMES);
    expect(warnSpy).toHaveBeenCalled();
  });

  it('skips remote entries that are missing a URL or stdio command', async () => {
    vi.stubEnv(SYSTEM_MCP_CONFIG_URL_ENV, REMOTE_CONFIG_URL);
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue(
        jsonResponse({
          'missing-url': { type: 'http', description: 'no url' },
          'missing-command': { type: 'stdio' },
          valid: { type: 'http', url: 'https://valid.example.test/mcp' },
        })
      )
    );

    const names = (await resolveSystemDefaultMcpServers()).map((server) => server.name);

    expect(names).toContain('valid');
    expect(names).not.toContain('missing-url');
    expect(names).not.toContain('missing-command');
  });
});
