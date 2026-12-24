interface BrandMarkProps {
  size?: number;
  className?: string;
}

/**
 * Two fields with the front as the gap between them. The right field takes the
 * accent, so in the editor it shows the active faction. app/icon.svg repeats
 * these paths; change both together.
 */
export function BrandMark({ size = 20, className }: BrandMarkProps) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 20 20"
      aria-hidden="true"
      focusable="false"
      className={className}
    >
      <path
        fill="currentColor"
        d="M3 0h8.27L8.86 5.43l3.94 3.76-6.49 3.52L7.97 20H3a3 3 0 0 1-3-3V3a3 3 0 0 1 3-3Z"
      />
      <path
        fill="var(--accent, #ff4d4d)"
        d="M13.35 0H17a3 3 0 0 1 3 3v14a3 3 0 0 1-3 3H9.92L8.49 13.69 16 9.61l-4.86-4.64Z"
      />
    </svg>
  );
}
