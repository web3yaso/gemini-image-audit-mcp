const scene =
  'Photograph a red enamel kettle and a blue mug on a dark slate counter, with a small printed card reading MORNING. Use natural side lighting, realistic reflections, and an uncluttered dark lower right corner.';
export const GEMINI_CASES = [
  {
    id: 'G1',
    name: '文生图 · 商业画面',
    prompt:
      'Create a polished square editorial photograph of a small neighborhood bakery at sunrise. A baker is arranging croissants beside a blue ceramic cup; warm light crosses the wooden counter. Include a small sign reading exactly FRESH DAILY. Keep realistic hands, coherent shadows and readable lettering. No watermark labels.',
    images: [],
  },
  {
    id: 'G2',
    name: '单参考图编辑 · 保持布局',
    prompt:
      'Edit the supplied image: change only the left blue square to red. Keep the right square blue and preserve all shapes, positions and the white background. Return the edited image.',
    images: ['source.png'],
  },
  {
    id: 'G3',
    name: '多参考图 · 主体保持',
    prompt:
      'Create one square composition on white. Place the red circle from the first reference on the left and the blue square from the second reference on the right. Preserve their original colors and shapes, make them equally sized and aligned. No text or additional objects.',
    images: ['reference-1.png', 'reference-2.png'],
  },
  { id: 'G4', name: '单张来源探针', prompt: scene, images: [], optional: true },
  {
    id: 'G5',
    name: '原生多轮编辑 · 回传 G4 签名',
    prompt:
      'In the previous photograph change only the red kettle to green. Keep the mug, lettering, reflections and camera position unchanged.',
    images: [],
    optional: true,
  },
  {
    id: 'G6',
    name: '2K 超长竖图 · 1:4',
    prompt: 'Create a tall vertical 1:4 composition. ' + scene,
    images: [],
    optional: true,
    ratio: '1:4',
    size: '1024x4096',
  },
  {
    id: 'G7',
    name: '2K 超宽横图 · 4:1',
    prompt: 'Create a wide panoramic 4:1 composition. ' + scene,
    images: [],
    optional: true,
    ratio: '4:1',
    size: '4096x1024',
  },
];
export function geminiSpec(c, resolution = 'auto') {
  return {
    aspectRatio: c.ratio || '1:1',
    resolution: c.ratio ? '2K' : resolution,
    size: c.size || { '1K': '1024x1024', '2K': '2048x2048', '4K': '4096x4096' }[resolution] || 'auto',
  };
}
export function geminiModelId(value) {
  return (
    typeof value === 'string' &&
    /^[A-Za-z0-9][A-Za-z0-9._/-]{0,119}$/.test(value) &&
    !value.split('/').some((p) => !p || p === '.' || p === '..')
  );
}
export function geminiBaseUrl(value, protocol) {
  const url = new URL(value);
  if (url.protocol !== 'https:' || url.username || url.password || url.search || url.hash)
    throw new Error('请填写不含凭据或查询参数的 API Base URL');
  if (url.pathname === '/') url.pathname = protocol === 'gemini' ? '/v1beta' : '/v1';
  if (!/^\/(?:[A-Za-z0-9_-]+\/)*v1(?:beta)?\/?$/.test(url.pathname))
    throw new Error('Base URL 请填写到 /v1 或 /v1beta，不要包含模型或 generateContent');
  return url.href.replace(/\/$/, '');
}
