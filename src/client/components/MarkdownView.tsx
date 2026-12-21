import { memo, useEffect, useMemo, useRef, useState } from 'react'
import { parseInlineMarkdown, parseMarkdownBlocks, type MarkdownBlock } from '../markdown.js'
import { theme } from '../theme.js'
import { HighlightText } from './HighlightText.js'

function InlineContent({ text, searchQuery }: { text: string; searchQuery: string }) {
  const tokens = useMemo(() => parseInlineMarkdown(text), [text])
  return (
    <>
      {tokens.map((tok, i) => {
        switch (tok.type) {
          case 'code':
            return (
              <code
                key={i}
                style={{
                  fontFamily: theme.mono,
                  fontSize: '0.9em',
                  padding: '1px 4px',
                  borderRadius: '4px',
                  backgroundColor: 'rgba(255, 255, 255, 0.08)',
                  color: theme.textPrimary,
                }}
              >
                {searchQuery ? <HighlightText text={tok.text} query={searchQuery} /> : tok.text}
              </code>
            )
          case 'bold':
            return (
              <strong key={i} style={{ fontWeight: 600 }}>
                {searchQuery ? <HighlightText text={tok.text} query={searchQuery} /> : tok.text}
              </strong>
            )
          case 'italic':
            return (
              <em key={i}>
                {searchQuery ? <HighlightText text={tok.text} query={searchQuery} /> : tok.text}
              </em>
            )
          case 'link':
            return (
              <a
                key={i}
                href={tok.href}
                target="_blank"
                rel="noopener noreferrer"
                style={{ color: theme.accent, textDecoration: 'underline' }}
              >
                {searchQuery ? <HighlightText text={tok.label} query={searchQuery} /> : tok.label}
              </a>
            )
          case 'text':
            return (
              <span key={i}>
                {searchQuery ? <HighlightText text={tok.text} query={searchQuery} /> : tok.text}
              </span>
            )
        }
      })}
    </>
  )
}

function CodeBlock({
  lang,
  code,
  searchQuery,
}: {
  lang: string
  code: string
  searchQuery: string
}) {
  const [copied, setCopied] = useState(false)
  const timerRef = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)

  useEffect(() => {
    return () => {
      if (timerRef.current) clearTimeout(timerRef.current)
    }
  }, [])

  const onCopy = (): void => {
    try {
      if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
        void navigator.clipboard.writeText(code).then(() => {
          setCopied(true)
          if (timerRef.current) clearTimeout(timerRef.current)
          timerRef.current = setTimeout(() => setCopied(false), 1500)
        })
      }
    } catch {
      // Ignore clipboard failures
    }
  }

  return (
    <div
      style={{
        borderRadius: '6px',
        border: `1px solid ${theme.borderSubtle}`,
        backgroundColor: theme.bgBase,
        overflow: 'hidden',
      }}
    >
      <div
        style={{
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          padding: '3px 8px',
          fontSize: '10px',
          color: theme.textSecondary,
          borderBottom: `1px solid ${theme.borderSubtle}`,
          fontFamily: theme.mono,
        }}
      >
        <span>{lang || 'code'}</span>
        <button
          type="button"
          onClick={onCopy}
          style={{
            border: `1px solid ${copied ? theme.success : theme.borderSubtle}`,
            background: 'transparent',
            color: copied ? theme.success : theme.textSecondary,
            borderRadius: '4px',
            padding: '1px 6px',
            fontSize: '10px',
            cursor: 'pointer',
          }}
        >
          {copied ? '已复制' : '复制'}
        </button>
      </div>
      <pre
        style={{
          margin: 0,
          padding: '8px 10px',
          overflowX: 'auto',
          fontFamily: theme.mono,
          fontSize: '11px',
          lineHeight: 1.5,
          color: theme.textPrimary,
          whiteSpace: 'pre',
        }}
      >
        {searchQuery ? <HighlightText text={code} query={searchQuery} /> : code}
      </pre>
    </div>
  )
}

function renderBlock(block: MarkdownBlock, key: number, searchQuery: string) {
  switch (block.type) {
    case 'heading': {
      const sizes: Record<1 | 2 | 3 | 4, string> = {
        1: '16px',
        2: '14px',
        3: '13px',
        4: '12px',
      }
      return (
        <div
          key={key}
          style={{
            fontSize: sizes[block.level],
            fontWeight: 700,
            lineHeight: 1.35,
            paddingBottom: block.level <= 2 ? '4px' : undefined,
            borderBottom: block.level <= 2 ? `1px solid ${theme.borderSubtle}` : undefined,
            marginTop: key === 0 ? 0 : '6px',
          }}
        >
          <InlineContent text={block.text} searchQuery={searchQuery} />
        </div>
      )
    }
    case 'code':
      return <CodeBlock key={key} lang={block.lang} code={block.code} searchQuery={searchQuery} />
    case 'hr':
      return (
        <hr
          key={key}
          style={{ border: 'none', borderTop: `1px solid ${theme.borderSubtle}`, margin: '4px 0' }}
        />
      )
    case 'blockquote':
      return (
        <blockquote
          key={key}
          style={{
            margin: 0,
            padding: '4px 10px',
            borderLeft: `3px solid ${theme.accentBorder}`,
            backgroundColor: 'rgba(255, 255, 255, 0.03)',
            color: theme.textSecondary,
            fontSize: '12px',
            lineHeight: 1.55,
          }}
        >
          {block.lines.map((l, idx) => (
            <div key={idx}>
              <InlineContent text={l} searchQuery={searchQuery} />
            </div>
          ))}
        </blockquote>
      )
    case 'list': {
      const Tag = block.ordered ? 'ol' : 'ul'
      return (
        <Tag
          key={key}
          style={{
            margin: 0,
            paddingLeft: '18px',
            display: 'flex',
            flexDirection: 'column',
            gap: '4px',
            fontSize: '12px',
            lineHeight: 1.55,
          }}
        >
          {block.items.map((item, idx) => (
            <li
              key={idx}
              style={{
                listStyleType: item.checked !== undefined ? 'none' : undefined,
                marginLeft: item.checked !== undefined ? '-16px' : undefined,
              }}
            >
              {item.checked !== undefined && (
                <span
                  style={{
                    marginRight: '6px',
                    color: item.checked ? theme.success : theme.textSecondary,
                    fontWeight: 700,
                  }}
                >
                  {item.checked ? '☑' : '☐'}
                </span>
              )}
              <InlineContent text={item.text} searchQuery={searchQuery} />
            </li>
          ))}
        </Tag>
      )
    }
    case 'table':
      return (
        <div key={key} style={{ overflowX: 'auto' }}>
          <table
            style={{
              width: '100%',
              borderCollapse: 'collapse',
              fontSize: '11.5px',
              lineHeight: 1.45,
            }}
          >
            <thead>
              <tr>
                {block.headers.map((h, idx) => (
                  <th
                    key={idx}
                    style={{
                      textAlign: 'left',
                      padding: '5px 8px',
                      borderBottom: `1px solid ${theme.border}`,
                      backgroundColor: theme.bgLayer2,
                      fontWeight: 600,
                    }}
                  >
                    <InlineContent text={h} searchQuery={searchQuery} />
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {block.rows.map((row, rIdx) => (
                <tr key={rIdx}>
                  {row.map((cell, cIdx) => (
                    <td
                      key={cIdx}
                      style={{
                        padding: '5px 8px',
                        borderBottom: `1px solid ${theme.borderSubtle}`,
                      }}
                    >
                      <InlineContent text={cell} searchQuery={searchQuery} />
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )
    case 'paragraph':
      return (
        <p key={key} style={{ margin: 0, fontSize: '12px', lineHeight: 1.6 }}>
          <InlineContent text={block.text} searchQuery={searchQuery} />
        </p>
      )
  }
}

export const MarkdownView = memo(function MarkdownView({
  content,
  searchQuery = '',
}: {
  content: string
  searchQuery?: string
}) {
  const blocks = useMemo(() => parseMarkdownBlocks(content), [content])
  return (
    <div
      style={{
        padding: '12px 14px',
        flex: 1,
        overflow: 'auto',
        display: 'flex',
        flexDirection: 'column',
        gap: '10px',
        color: theme.textPrimary,
      }}
    >
      {blocks.map((block, i) => renderBlock(block, i, searchQuery))}
    </div>
  )
})
