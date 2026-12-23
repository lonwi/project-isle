import type { AgentRole } from '../sim-core/index.ts'

export function AgentPortrait({ role }: { role: AgentRole }) {
  if (role === 'scout') {
    return (
      <svg viewBox="0 0 64 64" aria-hidden="true">
        <circle cx="32" cy="32" r="32" fill="#1d4a34" />
        <ellipse cx="32" cy="58" rx="18" ry="10" fill="#2f6a40" />
        <circle cx="32" cy="30" r="13" fill="#e2b48a" />
        <path d="M16 24c4-12 28-12 32 0-8-3-24-3-32 0z" fill="#2c5a34" />
        <path d="M18 22h28l-3 5H21z" fill="#3f7a48" />
        <circle cx="27" cy="31" r="1.6" fill="#2a2118" />
        <circle cx="37" cy="31" r="1.6" fill="#2a2118" />
        <path d="M28 37c3 2 6 2 9 0" stroke="#8a5a3a" strokeWidth="1.4" fill="none" />
        <path d="M20 46c4-8 20-8 24 0v12H20z" fill="#3f7a48" />
        <path d="M40 40l10 8" stroke="#c4a06a" strokeWidth="2" />
      </svg>
    )
  }
  if (role === 'builder') {
    return (
      <svg viewBox="0 0 64 64" aria-hidden="true">
        <circle cx="32" cy="32" r="32" fill="#5a3a22" />
        <ellipse cx="32" cy="58" rx="18" ry="10" fill="#8a542c" />
        <circle cx="32" cy="31" r="13" fill="#e2b48a" />
        <path d="M18 24h28v6H18z" fill="#e0b15a" />
        <path d="M22 18h20l-2 7H24z" fill="#c4783a" />
        <circle cx="27" cy="32" r="1.6" fill="#2a2118" />
        <circle cx="37" cy="32" r="1.6" fill="#2a2118" />
        <path d="M28 38c3 2 6 2 8 0" stroke="#8a5a3a" strokeWidth="1.4" fill="none" />
        <path d="M20 47c4-8 20-8 24 0v12H20z" fill="#c4783a" />
        <rect x="42" y="40" width="4" height="14" rx="1" fill="#d8c08a" />
      </svg>
    )
  }
  return (
    <svg viewBox="0 0 64 64" aria-hidden="true">
      <circle cx="32" cy="32" r="32" fill="#1d3c4c" />
      <ellipse cx="32" cy="58" rx="18" ry="10" fill="#2f5d72" />
      <circle cx="32" cy="30" r="13" fill="#e2b48a" />
      <ellipse cx="32" cy="20" rx="16" ry="5" fill="#d8c48a" />
      <path d="M20 20c2-8 22-8 24 0" fill="#c4a46a" />
      <circle cx="27" cy="31" r="1.6" fill="#2a2118" />
      <circle cx="37" cy="31" r="1.6" fill="#2a2118" />
      <path d="M28 37c3 2 6 2 9 0" stroke="#8a5a3a" strokeWidth="1.4" fill="none" />
      <path d="M20 46c4-8 20-8 24 0v12H20z" fill="#3d6f8a" />
      <path d="M24 50h16" stroke="#e0b15a" strokeWidth="2" />
    </svg>
  )
}
