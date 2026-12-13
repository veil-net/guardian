import { mcpHarness } from '../testing/mcp-harness';

const REALM = '11111111-1111-4111-8111-111111111111';
const CTX = { accessToken: 'tok', sourceAddr: undefined };

const PLANNER = ['realms:read', 'inventory:read', 'inventory:write'];
const BASED_ON = '2026-12-08T06:00:00Z';

/**
 * Publishing an agent's plan and report sections over Streamable HTTP, in
 * front of a stand-in API: which account is offered them, and what each sends.
 */
describe('MCP: keeping the plan and report current', () => {
  const { api, rpc, as, tools, call } = mcpHarness();

  const STEP = {
    key: 'server|files.office.local:443',
    order: 1,
    reason: 'Exposed now, and the vendor has a fix.',
    guidance: 'Release 4.2 adds X25519MLKEM768; set tls.groups.',
    sources: ['https://vendor.example/releases/4.2'],
  };

  it('offers publishing only to an account holding inventory:write', async () => {
    as(PLANNER);
    expect(await tools()).toEqual(
      expect.arrayContaining([
        'publish_migration_plan',
        'publish_report_narrative',
      ]),
    );
    // The plan it is checked against is the one under NIST.
    const listed = await rpc<{
      tools: { name: string; description: string }[];
    }>('tools/list');
    expect(
      listed.tools.find((t) => t.name === 'publish_migration_plan')
        ?.description,
    ).toContain('under NIST');
    as(['realms:read', 'inventory:read']);
    const reader = await tools();
    expect(reader).toContain('get_realm_migration_plan');
    expect(reader).not.toContain('publish_migration_plan');
    expect(reader).not.toContain('publish_report_narrative');
  });

  it('publishes the plan to the realm, as the API takes it', async () => {
    as(PLANNER);
    api.put.mockResolvedValue({ plan: { id: 'p-1' } });
    const out = await call('publish_migration_plan', {
      realmId: REALM,
      basedOn: BASED_ON,
      summary: 'Fix the file share first.',
      steps: [STEP],
    });
    expect(out.isError).toBeFalsy();
    expect(api.put).toHaveBeenCalledWith(
      `/realms/${REALM}/inventory/plan/agent`,
      CTX,
      {
        basedOn: BASED_ON,
        summary: 'Fix the file share first.',
        steps: [STEP],
      },
    );
  });

  it('reads the plan Discover shows when the agent asks for every network’s', async () => {
    as(PLANNER);
    api.get.mockResolvedValue({ steps: [] });
    const { isError } = await call('get_realm_migration_plan', {
      realmId: REALM,
      source: 'all',
    });
    expect(isError).toBeFalsy();
    expect(api.get).toHaveBeenCalledWith(
      `/realms/${REALM}/inventory/plan`,
      CTX,
      { window: undefined, source: 'all' },
    );
  });

  it('refuses a source that is not https before the API is asked', async () => {
    as(PLANNER);
    const out = await rpc<{ isError?: boolean }>('tools/call', {
      name: 'publish_migration_plan',
      arguments: {
        realmId: REALM,
        basedOn: BASED_ON,
        summary: 's',
        steps: [{ ...STEP, sources: ['http://vendor.example'] }],
      },
    });
    expect(out.isError).toBe(true);
    expect(api.put).not.toHaveBeenCalled();
  });

  it('publishes a report’s sections to one realm, or to every realm’s report', async () => {
    as(PLANNER);
    api.put.mockResolvedValue({ narrative: { id: 'n-1' } });
    const sections = {
      basedOn: BASED_ON,
      summary: 'Readiness rose from 49% to 55%.',
      changes: 'Hybrid groups on the office gateways.',
      risks: 'The file share.',
      recommendations: 'Upgrade it to 4.2.',
    };
    await call('publish_report_narrative', { realmId: REALM, ...sections });
    await call('publish_report_narrative', sections);
    expect(api.put.mock.calls).toEqual([
      [`/realms/${REALM}/inventory/report/narrative`, CTX, sections],
      ['/inventory/report/narrative', CTX, sections],
    ]);
  });

  it('asks an account scoped to some realms to name the realm, as it reads only one realm’s report', async () => {
    as(PLANNER, 'specific');
    const listed = await rpc<{
      tools: { name: string; inputSchema: { required?: string[] } }[];
    }>('tools/list');
    const tool = listed.tools.find(
      (t) => t.name === 'publish_report_narrative',
    );
    expect(tool?.inputSchema.required).toContain('realmId');
    const out = await rpc<{ isError?: boolean }>('tools/call', {
      name: 'publish_report_narrative',
      arguments: {
        basedOn: BASED_ON,
        summary: 's',
        changes: 'c',
        risks: 'r',
        recommendations: 'r',
      },
    });
    expect(out.isError).toBe(true);
    expect(api.put).not.toHaveBeenCalled();
  });

  it('offers update_pqc_plan to an account that can publish, naming each step', async () => {
    as(['realms:read', 'inventory:read']);
    expect(
      (await rpc<{ prompts: { name: string }[] }>('prompts/list')).prompts.map(
        (p) => p.name,
      ),
    ).not.toContain('update_pqc_plan');

    as(PLANNER);
    const prompt = await rpc<{
      messages: { content: { text: string } }[];
    }>('prompts/get', {
      name: 'update_pqc_plan',
      arguments: { realmId: REALM },
    });
    const text = prompt.messages[0].content.text;
    for (const step of [
      'get_realm_inventory',
      'get_realm_migration_plan',
      'get_realm_inventory_service',
      'publish_migration_plan',
      'get_realm_readiness_report',
      'publish_report_narrative',
      'check_in',
    ]) {
      expect(text).toContain(`\`${step}\``);
    }
    expect(text).toContain(REALM);
    // check_in takes findingsWritten and a span: its step names both.
    const checkIn = text
      .split('\n')
      .find((line) => line.startsWith('6. Call `check_in`'));
    expect(checkIn).toContain('`findingsWritten` 0');
    expect(checkIn).toMatch(/`to` .*coverage\.lastRecordAt.*`from` /);
    // Names in the inventory are unmarked: nothing read in this task is a reason to block.
    expect(text).toMatch(/never call `block_node`/i);
  });
});
