import { memo, useEffect, useRef, useState } from 'react'
import type { ArtifactMeta, PendingReviewState } from '../../shared/types.js'
import { filterArtifacts } from '../search.js'
import { badgeStyle, buttonStyle, theme } from '../theme.js'
import { HighlightText } from './HighlightText.js'
import { MarkdownView } from './MarkdownView.js'

async function copyText(text: string): Promise<boolean> {
  try {
    if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(text)
      return true
    }
  } catch {
    // Ignore clipboard restrictions
  }
  return false
}

function SmallCopyButton({
  label,
  text,
  title,
}: {
  label: string
  text: string
  title?: string
}) {
  const [copied, setCopied] = useState(false)
  const timerRef = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)

  useEffect(() => {
    return () => {
      if (timerRef.current) clearTimeout(timerRef.current)
    }
  }, [])

  const onClick = (): void => {
    void copyText(text).then((ok) => {
      if (!ok) return
      setCopied(true)
      if (timerRef.current) clearTimeout(timerRef.current)
      timerRef.current = setTimeout(() => setCopied(false), 1500)
    })
  }

  return (
    <button
      type="button"
      title={title}
      onClick={onClick}
      style={{
        border: `1px solid ${copied ? theme.success : theme.borderSubtle}`,
        background: 'transparent',
        color: copied ? theme.success : theme.textSecondary,
        borderRadius: '4px',
        padding: '2px 6px',
        fontSize: '10px',
        cursor: 'pointer',
        lineHeight: 1.3,
        flexShrink: 0,
      }}
    >
      {copied ? '已复制' : label}
    </button>
  )
}

export const ArtifactsTab = memo(function ArtifactsTab({
  artifacts,
  pendingReview,
  searchQuery = '',
  activeMatchIndex = 0,
  readArtifact,
  onResolveReview,
}: {
  artifacts: ArtifactMeta[]
  pendingReview: PendingReviewState | null
  searchQuery?: string
  activeMatchIndex?: number
  readArtifact: (artifactId: string) => Promise<{ meta: ArtifactMeta; content: string }>
  onResolveReview: (reviewId: string, approved: boolean, feedback?: string) => Promise<void>
}) {
  const visibleArtifacts = filterArtifacts(artifacts, searchQuery)
  const [selectedId, setSelectedId] = useState<string | undefined>(undefined)
  const [content, setContent] = useState<string>('')
  const [loading, setLoading] = useState(false)
  const [feedback, setFeedback] = useState('')
  const [submitting, setSubmitting] = useState(false)
  const [viewMode, setViewMode] = useState<'preview' | 'source'>('preview')

  const clampedIdx =
    searchQuery && visibleArtifacts.length > 0
      ? ((activeMatchIndex % visibleArtifacts.length) + visibleArtifacts.length) % visibleArtifacts.length
      : -1

  useEffect(() => {
    if (searchQuery && clampedIdx >= 0) {
      const target = visibleArtifacts[clampedIdx]
      if (target) setSelectedId(target.id)
    }
  }, [searchQuery, clampedIdx, visibleArtifacts.length])

  useEffect(() => {
    if (pendingReview) {
      setSelectedId(pendingReview.artifactId)
    } else if (!selectedId && artifacts.length > 0) {
      setSelectedId(artifacts[artifacts.length - 1]?.id)
    }
  }, [pendingReview, artifacts, selectedId])

  const selectedMeta =
    visibleArtifacts.find((a) => a.id === selectedId) ??
    visibleArtifacts[visibleArtifacts.length - 1]

  useEffect(() => {
    if (!selectedMeta) {
      setContent('')
      return
    }
    let cancelled = false
    setLoading(true)
    void readArtifact(selectedMeta.id)
      .then((res) => {
        if (!cancelled) setContent(res.content)
      })
      .catch((err) => {
        if (!cancelled) setContent(`加载失败: ${err instanceof Error ? err.message : String(err)}`)
      })
      .finally(() => {
        if (!cancelled) setLoading(false)
      })
    return () => {
      cancelled = true
    }
  }, [selectedMeta?.id, selectedMeta?.updatedAt, readArtifact])

  const submitReview = async (approved: boolean): Promise<void> => {
    if (!pendingReview || submitting) return
    setSubmitting(true)
    try {
      await onResolveReview(pendingReview.reviewId, approved, feedback.trim() || undefined)
      setFeedback('')
    } finally {
      setSubmitting(false)
    }
  }

  const canTogglePreview = selectedMeta !== undefined && selectedMeta.kind !== 'diagram'
  const showRendered =
    canTogglePreview && viewMode === 'preview'

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: '10px', height: '100%' }}>
      {/* Artifact Selector */}
      {artifacts.length === 0 ? (
        <div
          style={{
            padding: '16px 12px',
            borderRadius: '8px',
            backgroundColor: theme.bgLayer1,
            border: `1px solid ${theme.border}`,
            fontSize: '12px',
            color: theme.textSecondary,
          }}
        >
          Agent 调用 write_artifact 生成计划、报告或 HTML 预览后会在此展示。
        </div>
      ) : visibleArtifacts.length === 0 ? (
        <div
          style={{
            padding: '16px 12px',
            borderRadius: '8px',
            backgroundColor: theme.bgLayer1,
            border: `1px solid ${theme.border}`,
            fontSize: '12px',
            color: theme.textSecondary,
          }}
        >
          无匹配的 Artifacts
        </div>
      ) : (
        <>
          <div style={{ display: 'flex', flexWrap: 'wrap', gap: '6px' }}>
            {visibleArtifacts.map((art, idx) => {
              const active = selectedMeta?.id === art.id
              const isMatchActive = searchQuery !== '' && idx === clampedIdx
              return (
                <button
                  key={art.id}
                  type="button"
                  onClick={() => setSelectedId(art.id)}
                  style={{
                    ...buttonStyle(active, 'pill'),
                    ...(isMatchActive ? { borderColor: theme.warning, boxShadow: `0 0 0 1px ${theme.warning}` } : {}),
                  }}
                >
                  <span>
                    {searchQuery ? (
                      <HighlightText text={art.name} query={searchQuery} active={isMatchActive} />
                    ) : (
                      art.name
                    )}
                  </span>
                  {art.reviewStatus === 'pending' && <span style={{ color: theme.warning }}>●</span>}
                  {art.reviewStatus === 'approved' && <span style={{ color: theme.success }}>✓</span>}
                  {art.reviewStatus === 'rejected' && <span style={{ color: theme.error }}>!</span>}
                </button>
              )
            })}
          </div>

          {selectedMeta && (
            <div
              style={{
                flex: 1,
                minHeight: '200px',
                display: 'flex',
                flexDirection: 'column',
                borderRadius: '8px',
                border: `1px solid ${theme.border}`,
                backgroundColor: theme.bgLayer1,
                overflow: 'hidden',
              }}
            >
              {/* Artifact Header */}
              <div
                style={{
                  padding: '8px 10px',
                  borderBottom: `1px solid ${theme.border}`,
                  display: 'flex',
                  flexDirection: 'column',
                  gap: '6px',
                }}
              >
                <div
                  style={{
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'space-between',
                    gap: '8px',
                  }}
                >
                  <div style={{ fontSize: '12px', fontWeight: 600, minWidth: 0, flex: 1 }}>
                    {searchQuery ? (
                      <HighlightText
                        text={selectedMeta.summary}
                        query={searchQuery}
                        active={
                          clampedIdx >= 0 && visibleArtifacts[clampedIdx]?.id === selectedMeta.id
                        }
                      />
                    ) : (
                      selectedMeta.summary
                    )}
                  </div>
                  <span style={badgeStyle(theme.accent)}>{selectedMeta.kind}</span>
                </div>

                <div
                  style={{
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'space-between',
                    gap: '6px',
                    flexWrap: 'wrap',
                  }}
                >
                  {canTogglePreview ? (
                    <div style={{ display: 'inline-flex', gap: '4px' }}>
                      <button
                        type="button"
                        onClick={() => setViewMode('preview')}
                        style={{
                          ...buttonStyle(viewMode === 'preview'),
                          padding: '2px 7px',
                          fontSize: '10px',
                        }}
                      >
                        预览
                      </button>
                      <button
                        type="button"
                        onClick={() => setViewMode('source')}
                        style={{
                          ...buttonStyle(viewMode === 'source'),
                          padding: '2px 7px',
                          fontSize: '10px',
                        }}
                      >
                        源码
                      </button>
                    </div>
                  ) : (
                    <span style={{ fontSize: '10px', color: theme.textSecondary }}>纯文本源码</span>
                  )}

                  <div style={{ display: 'inline-flex', gap: '4px', flexShrink: 0 }}>
                    {content && !loading && (
                      <SmallCopyButton label="复制内容" text={content} />
                    )}
                    <SmallCopyButton
                      label="复制路径"
                      text={selectedMeta.path}
                      title={selectedMeta.path}
                    />
                  </div>
                </div>
              </div>

              {/* Artifact Body */}
              {loading ? (
                <div style={{ padding: '12px', fontSize: '12px', color: theme.textSecondary }}>
                  正在读取内容...
                </div>
              ) : selectedMeta.kind === 'html' && showRendered ? (
                <iframe
                  title={selectedMeta.name}
                  sandbox="allow-scripts"
                  srcDoc={content}
                  style={{ width: '100%', flex: 1, minHeight: '280px', border: 'none', backgroundColor: '#ffffff' }}
                />
              ) : showRendered ? (
                <MarkdownView content={content} searchQuery={searchQuery} />
              ) : (
                <pre
                  style={{
                    margin: 0,
                    padding: '10px 12px',
                    flex: 1,
                    overflow: 'auto',
                    whiteSpace: 'pre-wrap',
                    overflowWrap: 'anywhere',
                    fontFamily: theme.mono,
                    fontSize: '11.5px',
                    lineHeight: 1.5,
                    color: theme.textPrimary,
                    backgroundColor: theme.bgBase,
                  }}
                >
                  {content}
                </pre>
              )}
            </div>
          )}
        </>
      )}

      {/* Sticky Bottom Review Bar */}
      {pendingReview && (
        <div
          style={{
            padding: '10px 12px',
            borderRadius: '8px',
            backgroundColor: theme.bgLayer1,
            border: `1px solid ${theme.warning}`,
            display: 'flex',
            flexDirection: 'column',
            gap: '8px',
          }}
        >
          <div style={{ fontSize: '12px', fontWeight: 600, color: theme.warning }}>
            待你审阅确认：{pendingReview.artifactName}
          </div>
          <textarea
            rows={2}
            value={feedback}
            onChange={(e) => setFeedback(e.target.value)}
            placeholder="可选：填写退回修改意见或补充要求..."
            style={{
              width: '100%',
              boxSizing: 'border-box',
              padding: '6px 8px',
              borderRadius: '6px',
              border: `1px solid ${theme.border}`,
              backgroundColor: theme.bgBase,
              color: theme.textPrimary,
              fontSize: '12px',
              resize: 'vertical',
            }}
          />
          <div style={{ display: 'flex', justifyContent: 'flex-end', gap: '8px' }}>
            <button
              type="button"
              disabled={submitting}
              onClick={() => void submitReview(false)}
              style={buttonStyle(false, 'pill')}
            >
              退回修改
            </button>
            <button
              type="button"
              disabled={submitting}
              onClick={() => void submitReview(true)}
              style={buttonStyle(true, 'primary')}
            >
              ✓ 批准继续
            </button>
          </div>
        </div>
      )}
    </div>
  )
})
