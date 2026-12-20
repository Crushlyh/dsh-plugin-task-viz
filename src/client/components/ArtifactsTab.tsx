import { useEffect, useState } from 'react'
import type { ArtifactMeta, SessionVizSnapshot } from '../../shared/types.js'
import { filterArtifacts } from '../search.js'
import { badgeStyle, buttonStyle, theme } from '../theme.js'
import { HighlightText } from './HighlightText.js'

export function ArtifactsTab({
  snapshot,
  searchQuery = '',
  activeMatchIndex = 0,
  readArtifact,
  onResolveReview,
}: {
  snapshot: SessionVizSnapshot
  searchQuery?: string
  activeMatchIndex?: number
  readArtifact: (artifactId: string) => Promise<{ meta: ArtifactMeta; content: string }>
  onResolveReview: (reviewId: string, approved: boolean, feedback?: string) => Promise<void>
}) {
  const { artifacts, pendingReview } = snapshot
  const visibleArtifacts = filterArtifacts(artifacts, searchQuery)
  const [selectedId, setSelectedId] = useState<string | undefined>(undefined)
  const [content, setContent] = useState<string>('')
  const [loading, setLoading] = useState(false)
  const [feedback, setFeedback] = useState('')
  const [submitting, setSubmitting] = useState(false)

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
              <div
                style={{
                  padding: '8px 10px',
                  borderBottom: `1px solid ${theme.border}`,
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'space-between',
                  gap: '8px',
                }}
              >
                <div style={{ fontSize: '12px', fontWeight: 600 }}>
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

              {selectedMeta.kind === 'html' ? (
                loading ? (
                  <div style={{ padding: '12px', fontSize: '12px', color: theme.textSecondary }}>
                    正在加载 HTML 预览...
                  </div>
                ) : (
                  <iframe
                    title={selectedMeta.name}
                    sandbox="allow-scripts"
                    srcDoc={content}
                    style={{ width: '100%', flex: 1, minHeight: '280px', border: 'none', backgroundColor: '#ffffff' }}
                  />
                )
              ) : (
                <pre
                  style={{
                    margin: 0,
                    padding: '10px 12px',
                    flex: 1,
                    overflow: 'auto',
                    whiteSpace: 'pre-wrap',
                    wordBreak: 'break-word',
                    fontFamily: selectedMeta.kind === 'diagram' ? theme.mono : 'inherit',
                    fontSize: '12px',
                    lineHeight: 1.55,
                    color: theme.textPrimary,
                  }}
                >
                  {loading ? '正在读取内容...' : content}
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
}
