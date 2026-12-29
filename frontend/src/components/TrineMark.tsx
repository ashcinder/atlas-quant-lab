/** Geometric Trine mark: three balanced precision facets forming a quiet architectural T. */
export function TrineMark({ size = 24, className }: { size?: number; className?: string }) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 32 32"
      fill="none"
      aria-hidden="true"
      className={className}
    >
      <rect x="4" y="6" width="24" height="4.2" rx="2.1" fill="currentColor" />
      <rect x="13.9" y="12.6" width="4.2" height="13.4" rx="2.1" fill="currentColor" />
      <path
        d="M21.4 17.8L25.8 13.4M25.8 13.4H22.2M25.8 13.4V17"
        stroke="var(--accent)"
        strokeWidth="2.4"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
      <circle cx="8.2" cy="18.2" r="2.2" fill="var(--accent)" opacity="0.88" />
    </svg>
  )
}
