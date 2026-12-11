/**
 * Provider Icons
 *
 * SVG icons for each LLM provider type.
 * All icons are rendered in the standard provider green (#22c55e) by default.
 *
 * Sources:
 *   removed Claude subscription — Claude logo, so a leftover row is still recognizable
 *   removed ChatGPT Codex subscription — OpenAI logo, so a leftover row is still recognizable
 *   openrouter        — OpenRouter logo (inline SVG, simpleicons.org/openrouter)
 *   ollama            — Ollama logo (Image, served by OUR backend: /static/logo-b26b34b9-83b.svg)
 *   google            — Gemini logo (inline SVG, simpleicons.org/googlegemini)
 *   zhipu-coding      — Z.ai logo (img, https://upload.wikimedia.org/wikipedia/commons/f/f4/Z.ai_%28company_logo%29.svg)
 */

import React from "react"
import { Image } from "react-native"
import { REMOVED_ANTHROPIC_OAUTH_TYPE, REMOVED_OPENAI_CODEX_OAUTH_TYPE } from "@teros/shared"
import { backendUrl } from "../../config/runtime"

// Shared CSS filter to tint external SVG images to the provider green (#22c55e)
const GREEN_FILTER =
  "brightness(0) saturate(100%) invert(74%) sepia(56%) saturate(450%) hue-rotate(93deg) brightness(95%) contrast(90%)"

// ─── Individual icons ─────────────────────────────────────────────────────────

function ClaudeIcon({ size = 13, color = "currentColor" }: { size?: number; color?: string }) {
  return (
    <svg width={size} height={size} viewBox="0 0 1200 1200" fill={color}>
      <path d="M 233.959793 800.214905 L 468.644287 668.536987 L 472.590637 657.100647 L 468.644287 650.738403 L 457.208069 650.738403 L 417.986633 648.322144 L 283.892639 644.69812 L 167.597321 639.865845 L 54.926208 633.825623 L 26.577238 627.785339 L 3.3e-05 592.751709 L 2.73832 575.27533 L 26.577238 559.248352 L 60.724873 562.228149 L 136.187973 567.382629 L 249.422867 575.194763 L 331.570496 580.026978 L 453.261841 592.671082 L 472.590637 592.671082 L 475.328857 584.859009 L 468.724915 580.026978 L 463.570557 575.194763 L 346.389313 495.785217 L 219.543671 411.865906 L 153.100723 363.543762 L 117.181267 339.060425 L 99.060455 316.107361 L 91.248367 266.01355 L 123.865784 230.093994 L 167.677887 233.073853 L 178.872513 236.053772 L 223.248367 270.201477 L 318.040283 343.570496 L 441.825592 434.738342 L 459.946411 449.798706 L 467.194672 444.64447 L 468.080597 441.020203 L 459.946411 427.409485 L 392.617493 305.718323 L 320.778564 181.932983 L 288.80542 130.630859 L 280.348999 99.865845 C 277.369171 87.221436 275.194641 76.590698 275.194641 63.624268 L 312.322174 13.20813 L 332.8591 6.604126 L 382.389313 13.20813 L 403.248352 31.328979 L 434.013519 101.71814 L 483.865753 212.537048 L 561.181274 363.221497 L 583.812134 407.919434 L 595.892639 449.315491 L 600.40271 461.959839 L 608.214783 461.959839 L 608.214783 454.711609 L 614.577271 369.825623 L 626.335632 265.61084 L 637.771851 131.516846 L 641.718201 93.745117 L 660.402832 48.483276 L 697.530334 24.000122 L 726.52356 37.852417 L 750.362549 72 L 747.060486 94.067139 L 732.886047 186.201416 L 705.100708 330.52356 L 686.979919 427.167847 L 697.530334 427.167847 L 709.61084 415.087341 L 758.496704 350.174561 L 840.644348 247.490051 L 876.885925 206.738342 L 919.167847 161.71814 L 946.308838 140.29541 L 997.61084 140.29541 L 1035.38269 196.429626 L 1018.469849 254.416199 L 965.637634 321.422852 L 921.825562 378.201538 L 859.006714 462.765259 L 819.785278 530.41626 L 823.409424 535.812073 L 832.75177 534.92627 L 974.657776 504.724915 L 1051.328979 490.872559 L 1142.818848 475.167786 L 1184.214844 494.496582 L 1188.724854 514.147644 L 1172.456421 554.335693 L 1074.604126 578.496765 L 959.838989 601.449829 L 788.939636 641.879272 L 786.845764 643.409485 L 789.261841 646.389343 L 866.255127 653.637634 L 899.194702 655.409424 L 979.812134 655.409424 L 1129.932861 666.604187 L 1169.154419 692.537109 L 1192.671265 724.268677 L 1188.724854 748.429688 L 1128.322144 779.194641 L 1046.818848 759.865845 L 856.590759 714.604126 L 791.355774 698.335754 L 782.335693 698.335754 L 782.335693 703.731567 L 836.69812 756.885986 L 936.322205 846.845581 L 1061.073975 962.81897 L 1067.436279 991.490112 L 1051.409424 1014.120911 L 1034.496704 1011.704712 L 924.885986 929.234924 L 882.604126 892.107544 L 786.845764 811.48999 L 780.483276 811.48999 L 780.483276 819.946289 L 802.550415 852.241699 L 919.087341 1027.409424 L 925.127625 1081.127686 L 916.671204 1098.604126 L 886.469849 1109.154419 L 853.288696 1103.114136 L 785.073914 1007.355835 L 714.684631 899.516785 L 657.906067 802.872498 L 650.979858 806.81897 L 617.476624 1167.704834 L 601.771851 1186.147705 L 565.530212 1200 L 535.328857 1177.046997 L 519.302124 1139.919556 L 535.328857 1066.550537 L 554.657776 970.792053 L 570.362488 894.68457 L 584.536926 800.134277 L 592.993347 768.724976 L 592.429626 766.630859 L 585.503479 767.516968 L 514.22821 865.369263 L 405.825531 1011.865906 L 320.053711 1103.677979 L 299.516815 1111.812256 L 263.919525 1093.369263 L 267.221497 1060.429688 L 287.114136 1031.114136 L 405.825531 880.107361 L 477.422913 786.52356 L 523.651062 732.483276 L 523.328918 724.671265 L 520.590698 724.671265 L 205.288605 929.395935 L 149.154434 936.644409 L 124.993355 914.01355 L 127.973183 876.885986 L 139.409409 864.80542 L 234.201385 799.570435 Z" />
    </svg>
  )
}

function OpenAIIcon({ size = 13, color = "currentColor" }: { size?: number; color?: string }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill={color}>
      <path d="M22.282 9.821a5.985 5.985 0 0 0-.516-4.91 6.046 6.046 0 0 0-6.51-2.9A6.065 6.065 0 0 0 4.981 4.18a5.985 5.985 0 0 0-3.998 2.9 6.046 6.046 0 0 0 .743 7.097 5.98 5.98 0 0 0 .51 4.911 6.051 6.051 0 0 0 6.515 2.9A5.985 5.985 0 0 0 13.26 24a6.056 6.056 0 0 0 5.772-4.206 5.99 5.99 0 0 0 3.997-2.9 6.056 6.056 0 0 0-.747-7.073zM13.26 22.43a4.476 4.476 0 0 1-2.876-1.04l.141-.081 4.779-2.758a.795.795 0 0 0 .392-.681v-6.737l2.02 1.168a.071.071 0 0 1 .038.052v5.583a4.504 4.504 0 0 1-4.494 4.494zM3.6 18.304a4.47 4.47 0 0 1-.535-3.014l.142.085 4.783 2.759a.771.771 0 0 0 .78 0l5.843-3.369v2.332a.08.08 0 0 1-.033.062L9.74 19.95a4.5 4.5 0 0 1-6.14-1.646zM2.34 7.896a4.485 4.485 0 0 1 2.366-1.973V11.6a.766.766 0 0 0 .388.676l5.815 3.355-2.02 1.168a.076.076 0 0 1-.071 0l-4.83-2.786A4.504 4.504 0 0 1 2.34 7.872zm16.597 3.855l-5.833-3.387L15.119 7.2a.076.076 0 0 1 .071 0l4.83 2.791a4.494 4.494 0 0 1-.676 8.105v-5.678a.79.79 0 0 0-.407-.667zm2.01-3.023l-.141-.085-4.774-2.782a.776.776 0 0 0-.785 0L9.409 9.23V6.897a.066.066 0 0 1 .028-.061l4.83-2.787a4.5 4.5 0 0 1 6.68 4.66zm-12.64 4.135l-2.02-1.164a.08.08 0 0 1-.038-.057V6.075a4.5 4.5 0 0 1 7.375-3.453l-.142.08L8.704 5.46a.795.795 0 0 0-.393.681zm1.097-2.365l2.602-1.5 2.607 1.5v2.999l-2.597 1.5-2.607-1.5z" />
    </svg>
  )
}

function OpenRouterIcon({ size = 13, color = "currentColor" }: { size?: number; color?: string }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill={color}>
      <path d="M16.804 1.957l7.22 4.105v.087L16.73 10.21l.017-2.117-.821-.03c-1.059-.028-1.611.002-2.268.11-1.064.175-2.038.577-3.147 1.352L8.345 11.03c-.284.195-.495.336-.68.455l-.515.322-.397.234.385.23.53.338c.476.314 1.17.796 2.701 1.866 1.11.775 2.083 1.177 3.147 1.352l.3.045c.694.091 1.375.094 2.825.033l.022-2.159 7.22 4.105v.087L16.589 22l.014-1.862-.635.022c-1.386.042-2.137.002-3.138-.162-1.694-.28-3.26-.926-4.881-2.059l-2.158-1.5a21.997 21.997 0 00-.755-.498l-.467-.28a55.927 55.927 0 00-.76-.43C2.908 14.73.563 14.116 0 14.116V9.888l.14.004c.564-.007 2.91-.622 3.809-1.124l1.016-.58.438-.274c.428-.28 1.072-.726 2.686-1.853 1.621-1.133 3.186-1.78 4.881-2.059 1.152-.19 1.974-.213 3.814-.138l.02-1.907z" />
    </svg>
  )
}

function OllamaIcon({ size = 13, color = "#22c55e" }: { size?: number; color?: string }) {
  // Served by the configured backend (works offline with a local backend).
  return (
    <Image
      source={{ uri: `${backendUrl()}/static/logo-b26b34b9-83b.svg` }}
      tintColor={color}
      style={{ width: size, height: size }}
    />
  )
}

function TerosIcon({ size = 13, color = "#22c55e" }: { size?: number; color?: string }) {
  // Teros "T" logomark — geometric, minimal
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 32 32"
      fill="none"
      xmlns="http://www.w3.org/2000/svg"
    >
      <rect width="32" height="32" rx="7" fill={color} fillOpacity="0.15" />
      <rect x="6" y="8" width="20" height="3.5" rx="1.75" fill={color} />
      <rect x="14.25" y="8" width="3.5" height="16" rx="1.75" fill={color} />
    </svg>
  )
}

function GeminiIcon({ size = 13, color = "currentColor" }: { size?: number; color?: string }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill={color}>
      <path d="M11.04 19.32Q12 21.51 12 24q0-2.49.93-4.68.96-2.19 2.58-3.81t3.81-2.55Q21.51 12 24 12q-2.49 0-4.68-.93a12.3 12.3 0 0 1-3.81-2.58 12.3 12.3 0 0 1-2.58-3.81Q12 2.49 12 0q0 2.49-.96 4.68-.93 2.19-2.55 3.81a12.3 12.3 0 0 1-3.81 2.58Q2.49 12 0 12q2.49 0 4.68.96 2.19.93 3.81 2.55t2.55 3.81" />
    </svg>
  )
}

function CloudflareIcon({ size = 13, color = "#F48120" }: { size?: number; color?: string }) {
  // Cloudflare-style geometric cloud icon
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 32 32"
      fill="none"
      xmlns="http://www.w3.org/2000/svg"
    >
      <rect width="32" height="32" rx="7" fill={color} fillOpacity="0.15" />
      <path
        d="M16 8c-3.5 0-6.5 2.3-7.5 5.5-.1.3-.3.5-.6.5h-.4C5.2 14 4 15.2 4 16.7c0 1.5 1.2 2.7 2.7 2.7h16.6c2.1 0 3.7-1.7 3.7-3.7 0-2-1.6-3.6-3.5-3.7-.3 0-.5-.2-.6-.5C22.5 10.3 19.5 8 16 8z"
        fill={color}
      />
      <circle cx="22" cy="12" r="2.5" fill={color} fillOpacity="0.6" />
    </svg>
  )
}

function FireworksIcon({ size = 13, color = "#E11D48" }: { size?: number; color?: string }) {
  // Fireworks AI — stylized spark/burst icon
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      xmlns="http://www.w3.org/2000/svg"
    >
      <path
        d="M12 2L13.5 8.5L20 7L15 11L20 15L13.5 13.5L12 20L10.5 13.5L4 15L9 11L4 7L10.5 8.5L12 2Z"
        fill={color}
      />
    </svg>
  )
}

function TogetherIcon({ size = 13, color = "#0F6FFF" }: { size?: number; color?: string }) {
  // Together AI — 2x2 grid of rounded squares, one highlighted (brand mark)
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      xmlns="http://www.w3.org/2000/svg"
    >
      <rect x="2" y="2" width="9" height="9" rx="4.5" fill={color} fillOpacity="0.35" />
      <rect x="13" y="2" width="9" height="9" rx="4.5" fill={color} fillOpacity="0.35" />
      <rect x="2" y="13" width="9" height="9" rx="4.5" fill={color} fillOpacity="0.35" />
      <rect x="13" y="13" width="9" height="9" rx="4.5" fill={color} />
    </svg>
  )
}

function HelmcodeIcon({ size = 13, color = "#4934E1" }: { size?: number; color?: string }) {
  // Helmcode — official symbol mark (owner-provided helmcode-symbol-color.svg,
  // 2026-12-01; black variant is the same path). fillRule="evenodd" is REQUIRED:
  // both subpaths wind the same way, so without it the chevron cutout fills in
  // and the mark renders as a solid hexagon (~18% of pixels wrong, verified
  // with a raster diff).
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 115 157"
      fill={color}
      xmlns="http://www.w3.org/2000/svg"
    >
      <path
        fillRule="evenodd"
        clipRule="evenodd"
        d="M57.5 13C54.9373 13 52.3747 13.6439 50.1323 14.9317L7.20752 39.8829C2.72284 42.4585 0 47.2878 0 52.439V105.561C0 110.712 2.72284 115.541 7.20752 118.117L50.1323 143.068C52.3747 144.356 54.9373 145 57.5 145C60.0627 145 62.6253 144.356 64.8677 143.068L107.792 118.117C112.277 115.541 115 110.712 115 105.561V52.439C115 47.2878 112.277 42.4585 107.792 39.8829L64.8677 14.9317C62.6253 13.6439 60.0627 13 57.5 13ZM57.5 36.8244L20.0055 56.7423L57.4199 77.8294V122.302H57.5L97.6901 99.0459V60.285L57.5 36.8244Z"
      />
    </svg>
  )
}

function NaNBuildersIcon({ size = 13 }: { size?: number; color?: string }) {
  // NaN Builders — official mark (hexagon + infinity, cyan→violet gradient), inlined
  // from the brand SVG provided by the owner (2026-12-01; c2pa metadata stripped).
  // The artwork carries its own gradient, so the color prop is accepted for
  // signature compatibility with the other glyphs but unused.
  return (
    <svg width={size} height={size} viewBox="0 0 100 100" fill="none" xmlns="http://www.w3.org/2000/svg">
      <defs>
        <linearGradient id="nanb-gradient" x1="8" y1="0" x2="92" y2="0" gradientUnits="userSpaceOnUse">
          <stop offset="0" stopColor="#19c4ee" />
          <stop offset=".5" stopColor="#5a6fd8" />
          <stop offset="1" stopColor="#c04ddf" />
        </linearGradient>
      </defs>
      <path d="M50.00,3.81 L90.00,26.91 L90.00,73.09 L50.00,96.19 L10.00,73.09 L10.00,26.91Z" fill="none" stroke="url(#nanb-gradient)" strokeWidth="5" strokeLinejoin="round" />
      <path d="M79.00,50.00 L78.97,50.76 L78.88,51.51 L78.73,52.25 L78.53,52.98 L78.27,53.69 L77.96,54.37 L77.60,55.03 L77.19,55.65 L76.74,56.24 L76.25,56.79 L75.73,57.31 L75.18,57.78 L74.60,58.21 L73.99,58.60 L73.37,58.94 L72.73,59.25 L72.08,59.51 L71.42,59.73 L70.76,59.91 L70.09,60.05 L69.42,60.15 L68.76,60.22 L68.09,60.25 L67.44,60.25 L66.79,60.22 L66.14,60.16 L65.51,60.07 L64.89,59.96 L64.27,59.82 L63.67,59.67 L63.08,59.49 L62.50,59.29 L61.93,59.07 L61.38,58.84 L60.83,58.60 L60.30,58.33 L59.78,58.06 L59.27,57.78 L58.77,57.48 L58.29,57.18 L57.81,56.86 L57.34,56.54 L56.88,56.21 L56.43,55.87 L55.99,55.53 L55.55,55.18 L55.13,54.83 L54.71,54.48 L54.29,54.11 L53.88,53.75 L53.48,53.38 L53.08,53.01 L52.69,52.64 L52.30,52.27 L51.91,51.89 L51.52,51.52 L51.14,51.14 L50.76,50.76 L50.38,50.38 L50.00,50.00 L49.62,49.62 L49.24,49.24 L48.86,48.86 L48.48,48.48 L48.09,48.11 L47.70,47.73 L47.31,47.36 L46.92,46.99 L46.52,46.62 L46.12,46.25 L45.71,45.89 L45.29,45.52 L44.87,45.17 L44.45,44.82 L44.01,44.47 L43.57,44.13 L43.12,43.79 L42.66,43.46 L42.19,43.14 L41.71,42.82 L41.23,42.52 L40.73,42.22 L40.22,41.94 L39.70,41.67 L39.17,41.40 L38.62,41.16 L38.07,40.93 L37.50,40.71 L36.92,40.51 L36.33,40.33 L35.73,40.18 L35.11,40.04 L34.49,39.93 L33.86,39.84 L33.21,39.78 L32.56,39.75 L31.91,39.75 L31.24,39.78 L30.58,39.85 L29.91,39.95 L29.24,40.09 L28.58,40.27 L27.92,40.49 L27.27,40.75 L26.63,41.06 L26.01,41.40 L25.40,41.79 L24.82,42.22 L24.27,42.69 L23.75,43.21 L23.26,43.76 L22.81,44.35 L22.40,44.97 L22.04,45.63 L21.73,46.31 L21.47,47.02 L21.27,47.75 L21.12,48.49 L21.03,49.24 L21.00,50.00 L21.03,50.76 L21.12,51.51 L21.27,52.25 L21.47,52.98 L21.73,53.69 L22.04,54.37 L22.40,55.03 L22.81,55.65 L23.26,56.24 L23.75,56.79 L24.27,57.31 L24.82,57.78 L25.40,58.21 L26.01,58.60 L26.63,58.94 L27.27,59.25 L27.92,59.51 L28.58,59.73 L29.24,59.91 L29.91,60.05 L30.58,60.15 L31.24,60.22 L31.91,60.25 L32.56,60.25 L33.21,60.22 L33.86,60.16 L34.49,60.07 L35.11,59.96 L35.73,59.82 L36.33,59.67 L36.92,59.49 L37.50,59.29 L38.07,59.07 L38.62,58.84 L39.17,58.60 L39.70,58.33 L40.22,58.06 L40.73,57.78 L41.23,57.48 L41.71,57.18 L42.19,56.86 L42.66,56.54 L43.12,56.21 L43.57,55.87 L44.01,55.53 L44.45,55.18 L44.87,54.83 L45.29,54.48 L45.71,54.11 L46.12,53.75 L46.52,53.38 L46.92,53.01 L47.31,52.64 L47.70,52.27 L48.09,51.89 L48.48,51.52 L48.86,51.14 L49.24,50.76 L49.62,50.38 L50.00,50.00 L50.38,49.62 L50.76,49.24 L51.14,48.86 L51.52,48.48 L51.91,48.11 L52.30,47.73 L52.69,47.36 L53.08,46.99 L53.48,46.62 L53.88,46.25 L54.29,45.89 L54.71,45.52 L55.13,45.17 L55.55,44.82 L55.99,44.47 L56.43,44.13 L56.88,43.79 L57.34,43.46 L57.81,43.14 L58.29,42.82 L58.77,42.52 L59.27,42.22 L59.78,41.94 L60.30,41.67 L60.83,41.40 L61.38,41.16 L61.93,40.93 L62.50,40.71 L63.08,40.51 L63.67,40.33 L64.27,40.18 L64.89,40.04 L65.51,39.93 L66.14,39.84 L66.79,39.78 L67.44,39.75 L68.09,39.75 L68.76,39.78 L69.42,39.85 L70.09,39.95 L70.76,40.09 L71.42,40.27 L72.08,40.49 L72.73,40.75 L73.37,41.06 L73.99,41.40 L74.60,41.79 L75.18,42.22 L75.73,42.69 L76.25,43.21 L76.74,43.76 L77.19,44.35 L77.60,44.97 L77.96,45.63 L78.27,46.31 L78.53,47.02 L78.73,47.75 L78.88,48.49 L78.97,49.24Z" fill="none" stroke="url(#nanb-gradient)" strokeWidth="5" strokeLinejoin="round" />
      <circle cx="78.80" cy="20.44" r="6.5" fill="url(#nanb-gradient)" />
      <circle cx="21.20" cy="79.56" r="6.5" fill="url(#nanb-gradient)" />
    </svg>
  )
}

function ZhipuIcon({ size = 13, color = "#22c55e" }: { size?: number; color?: string }) {
  // Source: https://upload.wikimedia.org/wikipedia/commons/f/f4/Z.ai_%28company_logo%29.svg
  // Inline SVG: rounded rect in provider color, Z shape cut out (transparent) via SVG mask.
  const id = "zhipu-mask"
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 30 30"
      fill="none"
      xmlns="http://www.w3.org/2000/svg"
    >
      <defs>
        <mask id={id}>
          {/* White = visible, black = cut out */}
          <rect x="1.49" y="1.49" width="27.02" height="27.02" rx="4" fill="white" />
          <path
            d="M15.47,7.1l-1.3,1.85c-0.2,0.29-0.54,0.47-0.9,0.47h-7.1V7.09C6.16,7.1,15.47,7.1,15.47,7.1z"
            fill="black"
          />
          <polygon points="24.3,7.1 13.14,22.91 5.7,22.91 16.86,7.1" fill="black" />
          <path
            d="M14.53,22.91l1.31-1.86c0.2-0.29,0.54-0.47,0.9-0.47h7.09v2.33H14.53z"
            fill="black"
          />
        </mask>
      </defs>
      <rect
        x="1.49"
        y="1.49"
        width="27.02"
        height="27.02"
        rx="4"
        fill={color}
        mask={`url(#${id})`}
      />
    </svg>
  )
}

// ─── Registry ─────────────────────────────────────────────────────────────────

/**
 * Maps providerType strings (from DB) to their icon component.
 * Add new providers here as they are onboarded.
 */
const PROVIDER_ICON_MAP: Record<string, React.FC<{ size?: number; color?: string }>> = {
  [REMOVED_ANTHROPIC_OAUTH_TYPE]: ClaudeIcon,
  anthropic: ClaudeIcon,
  [REMOVED_OPENAI_CODEX_OAUTH_TYPE]: OpenAIIcon,
  openai: OpenAIIcon,
  openrouter: OpenRouterIcon,
  ollama: OllamaIcon,
  "ollama-cloud": OllamaIcon,
  google: GeminiIcon,
  "google-gemini": GeminiIcon,
  "zhipu-coding": ZhipuIcon,
  zhipu: ZhipuIcon,
  zhipuai: ZhipuIcon,
  teros: TerosIcon,
  cloudflare: CloudflareIcon,
  fireworks: FireworksIcon,
  together: TogetherIcon,
  helmcode: HelmcodeIcon,
  "nan-builders": NaNBuildersIcon,
}

// ─── Public component ─────────────────────────────────────────────────────────

/** Whether a provider type has a brand glyph — callers draw their own fallback when it does not. */
export function hasProviderIcon(providerType: string): boolean {
  return providerType in PROVIDER_ICON_MAP
}

export function ProviderIcon({
  providerType,
  size = 13,
  color = "#22c55e",
}: {
  providerType: string
  size?: number
  color?: string
}) {
  const Icon = PROVIDER_ICON_MAP[providerType]
  if (!Icon) return null
  return <Icon size={size} color={color} />
}
