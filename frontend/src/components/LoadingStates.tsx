import type { CSSProperties, ReactNode, SVGProps } from "react";

/** A small faceted glint inspired by the Refract crystal. The caller supplies the status text. */
export function RefractLoader({ size = 18, ...props }: SVGProps<SVGSVGElement> & { size?: number }) {
  return (
    <svg
      viewBox="0 0 32 32"
      width={size}
      height={size}
      fill="none"
      aria-hidden="true"
      focusable="false"
      {...props}
      className={`refract-loader ${props.className ?? ""}`}>
      <path d="m16 2 4 10 10 4-10 4-4 10-4-10-10-4 10-4 4-10Z" fill="currentColor" opacity=".3" />
      <path d="m16 2 4 10-4 4V2Zm14 14-10 4-4-4h14ZM16 30l-4-10 4-4v14ZM2 16l10-4 4 4H2Z" fill="currentColor" />
    </svg>
  );
}

export function Skeleton({ className = "", style }: { className?: string; style?: CSSProperties }) {
  return <span className={`refract-skeleton ${className}`} style={style} />;
}

function SkeletonRegion({
  label,
  children,
  visibleStatus = false,
  statusAtBottom = false,
  className,
}: {
  label: string;
  children: ReactNode;
  visibleStatus?: boolean;
  statusAtBottom?: boolean;
  className?: string;
}) {
  const status = visibleStatus ? (
    <div className="refract-loading-status" role="status">
      <RefractLoader size={18} />
      <span>{label}</span>
    </div>
  ) : (
    <span className="sr-only" role="status">
      {label}
    </span>
  );
  return (
    <div className={className}>
      {!statusAtBottom && status}
      <div aria-hidden="true" aria-busy="true" className="refract-skeleton-group">
        {children}
      </div>
      {statusAtBottom && status}
    </div>
  );
}

const widths = ["65%", "48%", "78%", "55%", "70%", "42%"];

export function ChannelListSkeleton() {
  return (
    <SkeletonRegion label="Loading channels…">
      <div className="refract-channel-skeleton">
        {[0, 1].map((group) => (
          <div key={group}>
            <Skeleton className="refract-skeleton-heading" />
            {[0, 1, 2].map((row) => (
              <div key={row} className="shell-channel">
                <Skeleton className="refract-skeleton-icon" />
                <Skeleton style={{ width: widths[group * 3 + row] }} />
              </div>
            ))}
          </div>
        ))}
      </div>
    </SkeletonRegion>
  );
}

export function MessageListSkeleton({ label = "Loading messages…" }: { label?: string }) {
  return (
    <SkeletonRegion label={label} visibleStatus statusAtBottom className="refract-message-skeleton-region">
      <div className="refract-message-skeleton">
        {[0, 1, 2, 3].map((row) => (
          <div key={row} className="refract-message-skeleton-row">
            <Skeleton className="refract-skeleton-avatar" />
            <div className="refract-message-skeleton-lines">
              <Skeleton className="refract-skeleton-name" />
              <Skeleton style={{ width: widths[row] }} />
              {row % 2 === 0 && <Skeleton style={{ width: widths[row + 1] }} />}
            </div>
          </div>
        ))}
      </div>
    </SkeletonRegion>
  );
}

export function MemberListSkeleton() {
  return (
    <SkeletonRegion label="Loading members...">
      <div className="refract-member-skeleton">
        {[0, 1].map((group) => (
          <div key={group}>
            <Skeleton className="refract-skeleton-heading" />
            {[0, 1, 2].map((row) => (
              <div key={row} className="refract-member-skeleton-row">
                <Skeleton className="refract-skeleton-member-avatar" />
                <div className="refract-member-skeleton-lines">
                  <Skeleton style={{ width: widths[group * 3 + row] }} />
                  <Skeleton style={{ width: widths[(group * 3 + row + 2) % widths.length] }} />
                </div>
              </div>
            ))}
          </div>
        ))}
      </div>
    </SkeletonRegion>
  );
}
