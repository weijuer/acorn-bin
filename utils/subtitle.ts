export function vttToSrt(vttText: string): string {
  if (!vttText || typeof vttText !== 'string') return '';
  const normalized = vttText.replace(/\r\n/g, '\n').replace(/\r/g, '\n');
  const blocks = normalized.split(/\n{2,}/);
  const cues: string[] = [];
  let index = 1;

  for (const rawBlock of blocks) {
    const lines = rawBlock.split('\n').map((l) => l.trimEnd());
    if (
      lines.length === 0 ||
      /^WEBVTT/i.test(lines[0]) ||
      /^NOTE\b/i.test(lines[0]) ||
      /^STYLE\b/i.test(lines[0]) ||
      /^REGION\b/i.test(lines[0])
    ) {
      continue;
    }

    const timeLineIdx = lines.findIndex((l) => l.includes('-->'));
    if (timeLineIdx === -1) continue;

    const timeLine = lines[timeLineIdx];
    const timeMatch = timeLine.match(
      /^((?:\d{1,2}:)?\d{2}:\d{2}\.\d{3})\s*-->\s*((?:\d{1,2}:)?\d{2}:\d{2}\.\d{3})/
    );
    if (!timeMatch) continue;

    const padHours = (t: string) => (t.split(':').length === 2 ? `00:${t}` : t.padStart(12, '0'));
    const start = padHours(timeMatch[1]).replace('.', ',');
    const end = padHours(timeMatch[2]).replace('.', ',');

    const textLines = lines
      .slice(timeLineIdx + 1)
      .map((l) => l.replace(/<[^>]+>/g, ''))
      .filter((l) => l.length > 0);

    if (textLines.length === 0) continue;
    cues.push(`${index++}\n${start} --> ${end}\n${textLines.join('\n')}`);
  }

  return cues.join('\n\n') + (cues.length ? '\n' : '');
}
