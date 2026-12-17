import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { z } from 'zod/v4';
import { Audits } from './audits.js';
import { GEMINI_CASES } from './catalog.js';

const audits = new Audits();
const server = new McpServer({ name: 'gemini-image-audit', version: '1.0.0' });
const id = z.uuid();
const caseId = z.enum(GEMINI_CASES.map((c) => c.id));
function tool(name, description, inputSchema, handler, { write = false, network = false } = {}) {
  server.registerTool(
    name,
    {
      description,
      inputSchema,
      annotations: {
        readOnlyHint: !write,
        destructiveHint: name === 'stop_audit' || name === 'record_synthid',
        openWorldHint: network,
      },
    },
    async (args) => {
      try {
        const result = await handler(args);
        return { content: [{ type: 'text', text: JSON.stringify(result) }] };
      } catch (error) {
        const message = /^(HTTP \d{3}$|[\u4e00-\u9fff]|GEMINI_)/.test(error.message)
          ? error.message
          : '操作失败，请检查任务 ID、本机目录、文件格式和信任列表';
        return { isError: true, content: [{ type: 'text', text: message }] };
      }
    },
  );
}
tool('list_cases', '列出测试用例、提示词及协议要求，无需 API Key。', {}, () => ({
  cases: GEMINI_CASES,
  requirements: 'G5 仅支持原生协议，须与 G4 同批。每项最多一次生图请求。',
}));
tool('list_models', '查询该 Key 实际可见的模型，列出模型不保证可以生图。', {}, () => audits.models(), {
  network: true,
});
tool(
  'start_audit',
  '用户明确要求测试后才可调用。会产生上游费用，默认 G4 一次，最多七次。请保持进程运行并用 get_audit 查询结果。',
  {
    model: z.string().min(1).max(120),
    cases: z.array(caseId).min(1).max(7).optional(),
    resolution: z.enum(['auto', '1K', '2K', '4K']).optional(),
  },
  (args) => audits.start(args),
  { write: true, network: true },
);
tool(
  'get_audit',
  '读取任务进度、统计、逐张检测证据和原图路径。completed 仅代表任务已结束。',
  { id },
  ({ id }) => audits.get(id),
);
tool(
  'stop_audit',
  '停止当前任务和后续派发。已发请求可能仍会计费。',
  { id },
  ({ id }) => audits.stop(id),
  { write: true },
);
tool(
  'inspect_image',
  '本机只读检查指定输入目录内一张原图的 C2PA 和可见四角星。不会上传或检测 SynthID。',
  {
    name: z.string().min(1).max(255),
  },
  ({ name }) => audits.local(name),
);
tool(
  'record_synthid',
  '仅按用户提供或亲自查验的官方检测结果人工登记。禁止推测。detected 指 Google，other 指其他来源。',
  {
    id,
    caseId,
    digest: z.string().regex(/^[0-9a-f]{64}$/),
    status: z.enum(['detected', 'other', 'not_detected', 'uncertain', 'not_checked']),
  },
  (args) => audits.record(args),
  { write: true },
);
await server.connect(new StdioServerTransport());
