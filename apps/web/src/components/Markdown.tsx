import { parseMarkdown, type MdBlock, type MdInline, type MdListItem } from '@shopping/shared';
import { Fragment, useMemo } from 'react';

function Inline({ parts }: { parts: MdInline[] }) {
  return parts.map((p, i) => {
    switch (p.type) {
      case 'text':
        return <Fragment key={i}>{p.text}</Fragment>;
      case 'code':
        return <code key={i}>{p.text}</code>;
      case 'link':
        return (
          <a key={i} href={p.url} target="_blank" rel="noopener noreferrer">
            <Inline parts={p.children} />
          </a>
        );
      case 'bold':
        return (
          <strong key={i}>
            <Inline parts={p.children} />
          </strong>
        );
      case 'italic':
        return (
          <em key={i}>
            <Inline parts={p.children} />
          </em>
        );
      case 'strike':
        return (
          <s key={i}>
            <Inline parts={p.children} />
          </s>
        );
    }
  });
}

function ListItem({ item, onToggle }: { item: MdListItem; onToggle: (line: number) => void }) {
  const text = <Inline parts={item.children} />;
  return (
    <li style={{ marginLeft: `${item.depth * 1.4}em` }} className={item.checked ? 'md__item md__item--done' : 'md__item'}>
      {item.checked === undefined ? (
        <>
          <span className="md__bullet">{item.number === null ? '•' : `${item.number}.`}</span>
          <span>{text}</span>
        </>
      ) : (
        <label>
          <input type="checkbox" checked={item.checked} onChange={() => onToggle(item.line)} />
          <span>{text}</span>
        </label>
      )}
    </li>
  );
}

function Block({ block, onToggle }: { block: MdBlock; onToggle: (line: number) => void }) {
  switch (block.type) {
    case 'heading': {
      // The note's title is the heading above.
      const Tag = (['h3', 'h4', 'h5'] as const)[block.level - 1]!;
      return (
        <Tag>
          <Inline parts={block.children} />
        </Tag>
      );
    }
    case 'list':
      return (
        <ul>
          {block.items.map((i) => (
            <ListItem key={i.line} item={i} onToggle={onToggle} />
          ))}
        </ul>
      );
    case 'code':
      return <pre>{block.text}</pre>;
    case 'rule':
      return <hr />;
    default: {
      const lines = block.lines.map((l, i) => (
        <Fragment key={i}>
          {i > 0 && <br />}
          <Inline parts={l} />
        </Fragment>
      ));
      return block.type === 'quote' ? <blockquote>{lines}</blockquote> : <p>{lines}</p>;
    }
  }
}

/** A note's text, formatted; its checkboxes can be ticked (`onToggle` gets the line). */
export function Markdown({ text, onToggle }: { text: string; onToggle: (line: number) => void }) {
  const blocks = useMemo(() => parseMarkdown(text), [text]);
  return (
    <div className="md">
      {blocks.map((b, i) => (
        <Block key={i} block={b} onToggle={onToggle} />
      ))}
    </div>
  );
}
