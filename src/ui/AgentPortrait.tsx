import { useState } from 'react'
import type { AgentRole } from '../sim-core/index.ts'
import { portraitUrl } from '../render/agentArt.ts'

const TINT: Record<string, string> = {
  'rick-groves': '#1d4a34',
  'karen-krelin': '#24583a',
  'bob-moon': '#5a3a22',
  'marty-henson': '#6a4428',
  'ian-banwell': '#4a3a28',
  'doug-hammer': '#5a3220',
  'billy-tell': '#1d3c4c',
  'emma-herby': '#1d4c44',
  'dee-jarvis': '#3a2c4c',
  'iain-mcneil': '#2a3c34',
}

export function AgentPortrait({ role, catalogId }: { role: AgentRole; catalogId?: string }) {
  const src = portraitUrl(catalogId)
  const [failed, setFailed] = useState(false)
  if (src && !failed) {
    return <img src={src} alt="" draggable={false} onError={() => setFailed(true)} />
  }
  const bg = (catalogId && TINT[catalogId]) || (role === 'scout' ? '#1d4a34' : role === 'builder' ? '#5a3a22' : '#1d3c4c')
  const cloth = role === 'scout' ? '#3f7a48' : role === 'builder' ? '#c4783a' : '#3d6f8a'
  return (
    <svg viewBox="0 0 64 64" aria-hidden="true">
      <circle cx="32" cy="32" r="32" fill={bg} />
      <ellipse cx="32" cy="58" rx="18" ry="10" fill={cloth} />
      <circle cx="32" cy="30" r="13" fill="#e2b48a" />
      {role === 'scout' && <path d="M16 24c4-12 28-12 32 0-8-3-24-3-32 0z" fill="#2c5a34" />}
      {role === 'builder' && <path d="M18 24h28v6H18z" fill="#e0b15a" />}
      {role === 'envoy' && <ellipse cx="32" cy="20" rx="16" ry="5" fill="#d8c48a" />}
      <circle cx="27" cy="31" r="1.6" fill="#2a2118" />
      <circle cx="37" cy="31" r="1.6" fill="#2a2118" />
      <path d="M28 37c3 2 6 2 9 0" stroke="#8a5a3a" strokeWidth="1.4" fill="none" />
      <path d="M20 46c4-8 20-8 24 0v12H20z" fill={cloth} />
    </svg>
  )
}
