import type { ReactNode } from 'react';

interface JsonViewerProps {
  data: unknown;
}

/**
 * Recursively renders formatted JSON using safe React text nodes (no raw HTML injection).
 */
function renderValue(value: unknown, indent: number, path: string): ReactNode {
  if (value === null) {
    return <span className="text-neutral-400">null</span>;
  }

  if (typeof value === 'boolean') {
    return <span className="text-amber-300">{value ? 'true' : 'false'}</span>;
  }

  if (typeof value === 'number') {
    return <span className="text-sky-300 tabular-nums">{value}</span>;
  }

  if (typeof value === 'string') {
    return <span className="text-emerald-300">&quot;{value}&quot;</span>;
  }

  const pad = '  '.repeat(indent);
  const childPad = '  '.repeat(indent + 1);

  if (Array.isArray(value)) {
    if (value.length === 0) {
      return <span className="text-neutral-400">[]</span>;
    }

    return (
      <>
        <span className="text-neutral-400">[</span>
        {'\n'}
        {value.map((item, idx) => (
          <span key={`${path}-${idx}`}>
            {childPad}
            {renderValue(item, indent + 1, `${path}.${idx}`)}
            {idx < value.length - 1 ? <span className="text-neutral-400">,</span> : null}
            {'\n'}
          </span>
        ))}
        {pad}
        <span className="text-neutral-400">]</span>
      </>
    );
  }

  if (typeof value === 'object') {
    const entries = Object.entries(value as Record<string, unknown>);
    if (entries.length === 0) {
      return <span className="text-neutral-400">{'{}'}</span>;
    }

    return (
      <>
        <span className="text-neutral-400">{'{'}</span>
        {'\n'}
        {entries.map(([key, val], idx) => (
          <span key={`${path}.${key}`}>
            {childPad}
            <span className="text-neutral-200">&quot;{key}&quot;</span>
            <span className="text-neutral-400">: </span>
            {renderValue(val, indent + 1, `${path}.${key}`)}
            {idx < entries.length - 1 ? <span className="text-neutral-400">,</span> : null}
            {'\n'}
          </span>
        ))}
        {pad}
        <span className="text-neutral-400">{'}'}</span>
      </>
    );
  }

  return <span className="text-neutral-200">{String(value)}</span>;
}

export function JsonViewer({ data }: JsonViewerProps) {
  return (
    <pre className="m-0 font-mono text-[13px] leading-[1.6] text-ink whitespace-pre overflow-x-auto">
      <code>{renderValue(data, 0, 'root')}</code>
    </pre>
  );
}
