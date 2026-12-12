import type { ReactNode } from "react";
import { toolBrandLabel, type ToolBrand } from "@locus/shared";

/** Brand colour, and a one- or two-letter mark for services without a drawn glyph. */
const BADGE: Record<ToolBrand, readonly [color: string, mark: string]> = {
  jira: ["#2684FF", "J"],
  confluence: ["#1868DB", "C"],
  atlassian: ["#0052CC", "A"],
  bitbucket: ["#2684FF", "B"],
  github: ["#24292F", "GH"],
  gitlab: ["#FC6D26", "GL"],
  azuredevops: ["#0078D7", "Az"],
  gitea: ["#609926", "Gt"],
  forgejo: ["#FB923C", "Fj"],
  linear: ["#5E6AD2", "L"],
  slack: ["#4A154B", "S"],
  sentry: ["#362D59", "S"],
  grafana: ["#F46800", "G"],
  miro: ["#FFD02F", "M"],
  figma: ["#A259FF", "F"],
  incidentio: ["#F25533", "i"],
  datadog: ["#632CA6", "DD"],
  pagerduty: ["#06AC38", "P"],
  aws: ["#FF9900", "aws"],
  portainer: ["#13BEF9", "P"],
  kubernetes: ["#326CE5", "K"],
  launchdarkly: ["#405BFF", "LD"],
  unleash: ["#1A4049", "U"],
  gmail: ["#EA4335", "M"],
  gcal: ["#4285F4", "31"],
  gdrive: ["#1FA463", "D"],
  google: ["#4285F4", "G"],
  notion: ["#000000", "N"],
};

/** Simplified marks for the services people see most. Drawn on a 16×16 grid. */
const GLYPHS: Partial<Record<ToolBrand, ReactNode>> = {
  jira: (
    <>
      <path fill="#2684FF" d="M8 .8 15.2 8 8 15.2.8 8z" />
      <path fill="#fff" d="M8 5.2 10.8 8 8 10.8 5.2 8z" />
    </>
  ),
  bitbucket: (
    <>
      <path fill="#2684FF" d="M1 2h14l-2.1 12.2H3.1z" />
      <path fill="#fff" d="M6.1 6h3.8l-.6 3.8H6.7z" />
    </>
  ),
  confluence: (
    <>
      <path
        fill="#1868DB"
        d="M1.2 11.3c.9-1.4 2.5-3 4.6-3 2 0 4 1.5 6.2 2.6l-1.5 3c-1.7-.8-3.2-2-4.7-2-1 0-1.6.8-2.1 1.6z"
      />
      <path
        fill="#2684FF"
        d="M14.8 4.7c-.9 1.4-2.5 3-4.6 3-2 0-4-1.5-6.2-2.6l1.5-3c1.7.8 3.2 2 4.7 2 1 0 1.6-.8 2.1-1.6z"
      />
    </>
  ),
  github: (
    <path
      fill="currentColor"
      d="M8 0C3.58 0 0 3.58 0 8c0 3.54 2.29 6.53 5.47 7.59.4.07.55-.17.55-.38 0-.19-.01-.82-.01-1.49-2.01.37-2.53-.49-2.69-.94-.09-.23-.48-.94-.82-1.13-.28-.15-.68-.52-.01-.53.63-.01 1.08.58 1.23.82.72 1.21 1.87.87 2.33.66.07-.52.28-.87.51-1.07-1.78-.2-3.64-.89-3.64-3.95 0-.87.31-1.59.82-2.15-.08-.2-.36-1.02.08-2.12 0 0 .67-.21 2.2.82.64-.18 1.32-.27 2-.27.68 0 1.36.09 2 .27 1.53-1.04 2.2-.82 2.2-.82.44 1.1.16 1.92.08 2.12.51.56.82 1.27.82 2.15 0 3.07-1.87 3.75-3.65 3.95.29.25.54.73.54 1.48 0 1.07-.01 1.93-.01 2.2 0 .21.15.46.55.38A8.01 8.01 0 0 0 16 8c0-4.42-3.58-8-8-8z"
    />
  ),
  gitlab: (
    <>
      <path fill="#FC6D26" d="M8 15 1 9.6 2.6 2l2 5.6h6.8l2-5.6L15 9.6z" />
      <path fill="#E24329" d="M8 15 4.6 7.6h6.8z" />
    </>
  ),
  slack: (
    <>
      <rect fill="#36C5F0" x="1" y="5" width="7" height="2.6" rx="1.3" />
      <rect fill="#2EB67D" x="8.4" y="1" width="2.6" height="7" rx="1.3" />
      <rect fill="#ECB22E" x="8" y="8.4" width="7" height="2.6" rx="1.3" />
      <rect fill="#E01E5A" x="5" y="8" width="2.6" height="7" rx="1.3" />
    </>
  ),
  linear: (
    <>
      <circle fill="#5E6AD2" cx="8" cy="8" r="7" />
      <path
        stroke="#fff"
        strokeWidth="1.3"
        d="M3.5 9.5l3 3M3.2 6.6l6.2 6.2M4.6 4.4l7 7M6.6 3.2l6.2 6.2"
      />
    </>
  ),
  figma: (
    <>
      <path fill="#F24E1E" d="M5.5 1H8v5H5.5a2.5 2.5 0 0 1 0-5z" />
      <path fill="#FF7262" d="M8 1h2.5a2.5 2.5 0 0 1 0 5H8z" />
      <path fill="#A259FF" d="M5.5 6H8v5H5.5a2.5 2.5 0 0 1 0-5z" />
      <circle fill="#1ABCFE" cx="10.5" cy="8.5" r="2.5" />
      <path fill="#0ACF83" d="M5.5 11H8v2.5A2.5 2.5 0 1 1 5.5 11z" />
    </>
  ),
  gmail: (
    <>
      <rect fill="#fff" x="1" y="3" width="14" height="10" rx="1.2" />
      <path fill="none" stroke="#EA4335" strokeWidth="1.8" d="M1.9 4 8 8.6 14.1 4" />
      <path fill="#4285F4" d="M1 4.5v7.8c0 .4.3.7.7.7h1.6V6.2z" />
      <path fill="#34A853" d="M15 4.5v7.8c0 .4-.3.7-.7.7h-1.6V6.2z" />
    </>
  ),
  gdrive: (
    <>
      <path fill="#0F9D58" d="M5.5 1.5 1 9.3l2.3 4 4.5-7.8z" />
      <path fill="#F4B400" d="M5.5 1.5h5L15 9.3h-4.6z" />
      <path fill="#4285F4" d="M3.3 13.3h9.4L15 9.3H5.6z" />
    </>
  ),
  kubernetes: (
    <>
      <path fill="#326CE5" d="M8 .6l6.3 3 1.5 6.8-4.3 5.4H4.5L.2 10.4l1.5-6.8z" />
      <circle fill="none" stroke="#fff" strokeWidth="1.2" cx="8" cy="8.3" r="3" />
      <path stroke="#fff" strokeWidth="1.1" d="M8 3.6v9.4M3.6 7l8.8 2.6M12.4 7 3.6 9.6" />
    </>
  ),
};

export function ToolBrandIcon({ brand }: { brand: ToolBrand }) {
  const label = toolBrandLabel(brand);
  const glyph = GLYPHS[brand];
  const [color, mark] = BADGE[brand];
  return (
    <span className="tool-brand" title={label} aria-label={label} role="img" data-brand={brand}>
      <svg viewBox="0 0 16 16" width="12" height="12" aria-hidden="true">
        {glyph ?? (
          <>
            <rect x="0" y="0" width="16" height="16" rx="3.5" fill={color} />
            <text
              x="8"
              y="8"
              dy=".36em"
              textAnchor="middle"
              fontFamily="system-ui, sans-serif"
              fontWeight="700"
              fontSize={mark.length > 2 ? 6 : mark.length === 2 ? 7.5 : 10}
              fill={brand === "miro" ? "#050038" : "#fff"}
            >
              {mark}
            </text>
          </>
        )}
      </svg>
    </span>
  );
}
