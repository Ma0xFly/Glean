import type { SVGProps } from "react";

// 界面里自己画的线性图标，不引图标字体或网络请求，也不使用上游的图标资源。
type Props = SVGProps<SVGSVGElement> & { size?: number };

function Svg({ size = 18, children, ...rest }: Props & { children: React.ReactNode }) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={1.7}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      {...rest}
    >
      {children}
    </svg>
  );
}

export function IconSun(props: Props) {
  return (
    <Svg {...props}>
      <circle cx="12" cy="12" r="4" />
      <path d="M12 2.5v2.2M12 19.3v2.2M4.6 4.6l1.6 1.6M17.8 17.8l1.6 1.6M2.5 12h2.2M19.3 12h2.2M4.6 19.4l1.6-1.6M17.8 6.2l1.6-1.6" />
    </Svg>
  );
}

export function IconMoon(props: Props) {
  return (
    <Svg {...props}>
      <path d="M20 14.2A8.4 8.4 0 0 1 9.8 4a8.5 8.5 0 1 0 10.2 10.2z" />
    </Svg>
  );
}

export function IconArrowRight(props: Props) {
  return (
    <Svg {...props}>
      <path d="M4.5 12h14M13 6.5l6.5 5.5-6.5 5.5" />
    </Svg>
  );
}

export function IconChevronLeft(props: Props) {
  return (
    <Svg {...props}>
      <path d="M14.5 6.5 9 12l5.5 5.5" />
    </Svg>
  );
}

export function IconChevronRight(props: Props) {
  return (
    <Svg {...props}>
      <path d="M9.5 6.5 15 12l-5.5 5.5" />
    </Svg>
  );
}

export function IconList(props: Props) {
  return (
    <Svg {...props}>
      <path d="M8 6.5h11M8 12h11M8 17.5h11" />
      <path d="M4.5 6.5h.01M4.5 12h.01M4.5 17.5h.01" strokeWidth={2.4} />
    </Svg>
  );
}

export function IconStar(props: Props) {
  return (
    <Svg {...props}>
      <path d="M12 3.6l2.5 5.1 5.6.8-4 3.9.9 5.6-5-2.6-5 2.6.9-5.6-4-3.9 5.6-.8z" />
    </Svg>
  );
}

export function IconBookmark(props: Props) {
  return (
    <Svg {...props}>
      <path d="M6.5 4.5h11v15l-5.5-3.7-5.5 3.7z" />
    </Svg>
  );
}

export function IconArchive(props: Props) {
  return (
    <Svg {...props}>
      <path d="M4 7.5h16M5.5 7.5v11.5h13V7.5M9.5 11.5h5" />
    </Svg>
  );
}

export function IconPlus(props: Props) {
  return (
    <Svg {...props}>
      <path d="M12 5v14M5 12h14" />
    </Svg>
  );
}

export function IconMonitor(props: Props) {
  return (
    <Svg {...props}>
      <rect x="3.5" y="4.5" width="17" height="12" rx="2" />
      <path d="M9 20h6M12 16.5V20" />
    </Svg>
  );
}

export function IconFilter(props: Props) {
  return (
    <Svg {...props}>
      <path d="M4 6.5h16M7 12h10M10 17.5h4" />
    </Svg>
  );
}

export function IconSearch(props: Props) {
  return (
    <Svg {...props}>
      <circle cx="10.5" cy="10.5" r="5.75" />
      <path d="m14.75 14.75 4.75 4.75" />
    </Svg>
  );
}

export function IconClose(props: Props) {
  return (
    <Svg {...props}>
      <path d="m6 6 12 12M18 6 6 18" />
    </Svg>
  );
}

export function IconCheck(props: Props) {
  return (
    <Svg {...props}>
      <path d="m5 12.5 4.5 4.5L19 7" />
    </Svg>
  );
}
