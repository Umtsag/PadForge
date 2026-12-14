import React, { useState } from "react";
import {
  BUTTON_BITS,
  type InputBinding,
  type LiveTelemetry,
  type WizardTarget,
  type XboxTarget,
} from "../types/protocol";
import {
  TARGET_META,
  formatBindingSummary,
  isBindingCustomized,
} from "../lib/labels";
import xboxController3d from "../assets/xbox-controller-3d.png";

export type StudioSelectableTarget = XboxTarget | "LeftStick" | "RightStick";

interface XboxControllerSvgProps {
  telemetry?: LiveTelemetry | null;
  bindings?: Partial<Record<XboxTarget, InputBinding>>;
  highlightWizardTarget?: WizardTarget | null;
  selectedTarget?: StudioSelectableTarget | null;
  ignoreRawLt?: boolean;
  ignoreRawRt?: boolean;
  interactive?: boolean;
  onSelectTarget?: (target: StudioSelectableTarget) => void;
  className?: string;
}

/**
 * Pixel-exact coordinates measured directly from `src/assets/xbox-controller-3d.png` (986 x 731).
 * The 3D PNG and all SVG overlays share the exact same `viewBox="0 0 986 762"` coordinate system,
 * guaranteeing 0px drift at every window size and aspect ratio.
 */
const COORDS = {
  Guide: { cx: 493, cy: 161.5, r: 36.5 },
  Back: { cx: 425, cy: 253.5, r: 22.5 },
  Start: { cx: 560, cy: 253.5, r: 22.5 },
  Y: { cx: 729, cy: 192.5, r: 33.5 },
  B: { cx: 792.5, cy: 256, r: 33 },
  A: { cx: 729.5, cy: 317.5, r: 33.5 },
  X: { cx: 666, cy: 254.5, r: 33.5 },
  LS: { cx: 254, cy: 254, rCap: 55, rTravel: 24 },
  RS: { cx: 613, cy: 397, rCap: 55, rTravel: 24 },
  Dpad: {
    cx: 371,
    cy: 404,
    up: { x: 349, y: 336, w: 44, h: 46 },
    down: { x: 349, y: 426, w: 44, h: 46 },
    left: { x: 303, y: 382, w: 46, h: 44 },
    right: { x: 393, y: 382, w: 46, h: 44 },
  },
  LB: "M 176 134 C 194 102, 224 80, 314 74 C 330 74, 338 82, 344 92 C 282 94, 226 104, 176 134 Z",
  RB: "M 810 134 C 792 102, 762 80, 672 74 C 656 74, 648 82, 642 92 C 704 94, 760 104, 810 134 Z",
  LT: { x: 174, y: 12, w: 148, h: 44, rx: 14, tipX: 224 },
  RT: { x: 664, y: 12, w: 148, h: 44, rx: 14, tipX: 762 },
} as const;

export const XboxControllerSvg: React.FC<XboxControllerSvgProps> = ({
  telemetry,
  bindings,
  highlightWizardTarget,
  selectedTarget,
  ignoreRawLt = false,
  ignoreRawRt = false,
  interactive = true,
  onSelectTarget,
  className = "",
}) => {
  const [hovered, setHovered] = useState<StudioSelectableTarget | null>(null);

  const outButtons = telemetry?.out_buttons ?? 0;
  const outLt = telemetry?.out_lt ?? 0;
  const outRt = telemetry?.out_rt ?? 0;
  const outLx = telemetry?.out_lx ?? 0;
  const outLy = telemetry?.out_ly ?? 0;
  const outRx = telemetry?.out_rx ?? 0;
  const outRy = telemetry?.out_ry ?? 0;

  const norm = (v: number) => Math.max(-1, Math.min(1, v / 32767));
  const lxNorm = norm(outLx);
  const lyNorm = norm(outLy);
  const rxNorm = norm(outRx);
  const ryNorm = norm(outRy);

  const lxOffset = lxNorm * COORDS.LS.rTravel;
  const lyOffset = -lyNorm * COORDS.LS.rTravel;
  const rxOffset = rxNorm * COORDS.RS.rTravel;
  const ryOffset = -ryNorm * COORDS.RS.rTravel;

  const leftStickDeflected = Math.hypot(lxNorm, lyNorm) > 0.04;
  const rightStickDeflected = Math.hypot(rxNorm, ryNorm) > 0.04;

  const ltPct = Math.round((outLt / 255) * 100);
  const rtPct = Math.round((outRt / 255) * 100);

  const isPressed = (target: XboxTarget): boolean => {
    switch (target) {
      case "A":
        return Boolean(outButtons & BUTTON_BITS.A);
      case "B":
        return Boolean(outButtons & BUTTON_BITS.B);
      case "X":
        return Boolean(outButtons & BUTTON_BITS.X);
      case "Y":
        return Boolean(outButtons & BUTTON_BITS.Y);
      case "LB":
        return Boolean(outButtons & BUTTON_BITS.LEFT_SHOULDER);
      case "RB":
        return Boolean(outButtons & BUTTON_BITS.RIGHT_SHOULDER);
      case "L3":
        return Boolean(outButtons & BUTTON_BITS.LEFT_THUMB);
      case "R3":
        return Boolean(outButtons & BUTTON_BITS.RIGHT_THUMB);
      case "Back":
        return Boolean(outButtons & BUTTON_BITS.BACK);
      case "Start":
        return Boolean(outButtons & BUTTON_BITS.START);
      case "Guide":
        return Boolean(outButtons & BUTTON_BITS.GUIDE);
      case "DpadUp":
        return Boolean(outButtons & BUTTON_BITS.DPAD_UP);
      case "DpadDown":
        return Boolean(outButtons & BUTTON_BITS.DPAD_DOWN);
      case "DpadLeft":
        return Boolean(outButtons & BUTTON_BITS.DPAD_LEFT);
      case "DpadRight":
        return Boolean(outButtons & BUTTON_BITS.DPAD_RIGHT);
      case "LT":
        return outLt > 20;
      case "RT":
        return outRt > 20;
    }
  };

  const isWizardBtn = (target: XboxTarget): boolean =>
    highlightWizardTarget?.type === "Button" &&
    highlightWizardTarget.target === target;

  const isWizardLeftStick =
    highlightWizardTarget?.type === "Axis" &&
    (highlightWizardTarget.axis === "LeftX" ||
      highlightWizardTarget.axis === "LeftY");

  const isWizardRightStick =
    highlightWizardTarget?.type === "Axis" &&
    (highlightWizardTarget.axis === "RightX" ||
      highlightWizardTarget.axis === "RightY");

  const isDisabled = (target: XboxTarget): boolean =>
    bindings?.[target]?.type === "Disabled";

  const isCustom = (target: XboxTarget): boolean =>
    isBindingCustomized(target, bindings?.[target]);

  const handleClick = (target: StudioSelectableTarget) => {
    if (interactive && onSelectTarget) {
      onSelectTarget(target);
    }
  };

  const hoverHandlers = (target: StudioSelectableTarget) =>
    interactive
      ? {
          onMouseEnter: () => setHovered(target),
          onMouseLeave: () => setHovered((cur) => (cur === target ? null : cur)),
          onClick: () => handleClick(target),
        }
      : {};

  const cursorClass = interactive ? "cursor-pointer" : "";

  const getOverlayStyle = (target: XboxTarget) => {
    const pressed = isPressed(target);
    const wizard = isWizardBtn(target);
    const selected = selectedTarget === target;
    const isHov = hovered === target;
    const disabled = isDisabled(target);

    if (pressed) {
      return {
        fill: "#22C55E",
        fillOpacity: 0.26,
        stroke: "#22C55E",
        strokeWidth: 2.8,
        strokeOpacity: 1,
      };
    }
    if (wizard) {
      return {
        fill: "#F4F4F5",
        fillOpacity: 0.14,
        stroke: "#22C55E",
        strokeWidth: 2.6,
        strokeOpacity: 1,
      };
    }
    if (selected) {
      return {
        fill: "#F4F4F5",
        fillOpacity: 0.12,
        stroke: "#F4F4F5",
        strokeWidth: 2.4,
        strokeOpacity: 0.95,
      };
    }
    if (disabled) {
      return {
        fill: "#EF4444",
        fillOpacity: 0.12,
        stroke: "#EF4444",
        strokeWidth: 1.8,
        strokeOpacity: 0.65,
      };
    }
    if (isHov) {
      return {
        fill: "#F4F4F5",
        fillOpacity: 0.08,
        stroke: "#F4F4F5",
        strokeWidth: 1.6,
        strokeOpacity: 0.45,
      };
    }
    return {
      fill: "#FFFFFF",
      fillOpacity: 0,
      stroke: "transparent",
      strokeWidth: 0,
      strokeOpacity: 0,
    };
  };

  const renderCircleButton = (
    target: "A" | "B" | "X" | "Y" | "Guide" | "Back" | "Start",
    cx: number,
    cy: number,
    r: number,
  ) => {
    const st = getOverlayStyle(target);
    const wizard = isWizardBtn(target);
    const custom = isCustom(target);
    const disabled = isDisabled(target);
    const pressed = isPressed(target);

    return (
      <g key={target} className={cursorClass} {...hoverHandlers(target)}>
        <title>{`${TARGET_META[target].labelTr} — ${formatBindingSummary(bindings?.[target])}`}</title>

        {/* Crisp outer press ring */}
        {pressed && (
          <circle
            cx={cx}
            cy={cy}
            r={r + 4}
            fill="none"
            stroke="#F4F4F5"
            strokeWidth="1.4"
            strokeOpacity="0.85"
            pointerEvents="none"
          />
        )}

        {/* Crisp pulsing wizard beacon ring */}
        {wizard && (
          <circle
            cx={cx}
            cy={cy}
            r={r + 9}
            fill="none"
            stroke="#F4F4F5"
            strokeWidth="2.4"
            className="animate-wizard-pulse"
            pointerEvents="none"
          />
        )}

        {/* Main interactive circle overlay */}
        <circle
          cx={cx}
          cy={cy}
          r={r}
          fill={st.fill}
          fillOpacity={st.fillOpacity}
          stroke={st.stroke}
          strokeWidth={st.strokeWidth}
          strokeOpacity={st.strokeOpacity}
          className="transition-all duration-100"
        />

        {/* Disabled clean muted red slash */}
        {disabled && !pressed && (
          <line
            x1={cx - r * 0.52}
            y1={cy + r * 0.52}
            x2={cx + r * 0.52}
            y2={cy - r * 0.52}
            stroke="#EF4444"
            strokeWidth="2.2"
            strokeLinecap="round"
            opacity="0.78"
            pointerEvents="none"
          />
        )}

        {/* Custom override crisp indicator dot */}
        {custom && !disabled && (
          <circle
            cx={cx + r * 0.72}
            cy={cy - r * 0.72}
            r="4.5"
            fill="#F4F4F5"
            stroke="#09090B"
            strokeWidth="2"
            pointerEvents="none"
          />
        )}
      </g>
    );
  };

  const renderDpadArm = (
    target: "DpadUp" | "DpadDown" | "DpadLeft" | "DpadRight",
    rect: { x: number; y: number; w: number; h: number },
  ) => {
    const st = getOverlayStyle(target);
    const wizard = isWizardBtn(target);
    const custom = isCustom(target);
    const disabled = isDisabled(target);
    const pressed = isPressed(target);

    return (
      <g key={target} className={cursorClass} {...hoverHandlers(target)}>
        <title>{`${TARGET_META[target].labelTr} — ${formatBindingSummary(bindings?.[target])}`}</title>
        {pressed && (
          <rect
            x={rect.x - 3}
            y={rect.y - 3}
            width={rect.w + 6}
            height={rect.h + 6}
            rx="10"
            fill="none"
            stroke="#F4F4F5"
            strokeWidth="1.4"
            strokeOpacity="0.85"
            pointerEvents="none"
          />
        )}
        {wizard && (
          <rect
            x={rect.x - 5}
            y={rect.y - 5}
            width={rect.w + 10}
            height={rect.h + 10}
            rx="11"
            fill="none"
            stroke="#F4F4F5"
            strokeWidth="2.4"
            className="animate-wizard-pulse"
            pointerEvents="none"
          />
        )}
        <rect
          x={rect.x}
          y={rect.y}
          width={rect.w}
          height={rect.h}
          rx="8"
          fill={st.fill}
          fillOpacity={st.fillOpacity}
          stroke={st.stroke}
          strokeWidth={st.strokeWidth}
          strokeOpacity={st.strokeOpacity}
          className="transition-all duration-100"
        />
        {disabled && !pressed && (
          <line
            x1={rect.x + 10}
            y1={rect.y + rect.h - 10}
            x2={rect.x + rect.w - 10}
            y2={rect.y + 10}
            stroke="#EF4444"
            strokeWidth="2"
            strokeLinecap="round"
            opacity="0.75"
            pointerEvents="none"
          />
        )}
        {custom && !disabled && (
          <circle
            cx={rect.x + rect.w - 4}
            cy={rect.y + 4}
            r="4.2"
            fill="#F4F4F5"
            stroke="#09090B"
            strokeWidth="1.8"
            pointerEvents="none"
          />
        )}
      </g>
    );
  };

  const renderBumper = (
    target: "LB" | "RB",
    pathD: string,
    dotX: number,
    dotY: number,
  ) => {
    const st = getOverlayStyle(target);
    const wizard = isWizardBtn(target);
    const custom = isCustom(target);
    const disabled = isDisabled(target);

    return (
      <g key={target} className={cursorClass} {...hoverHandlers(target)}>
        <title>{`${TARGET_META[target].labelTr} — ${formatBindingSummary(bindings?.[target])}`}</title>
        {wizard && (
          <path
            d={pathD}
            fill="rgba(244,244,245,0.14)"
            stroke="#F4F4F5"
            strokeWidth="3"
            className="animate-wizard-pulse"
            pointerEvents="none"
          />
        )}
        <path
          d={pathD}
          fill={st.fill}
          fillOpacity={st.fillOpacity}
          stroke={st.stroke}
          strokeWidth={st.strokeWidth}
          strokeOpacity={st.strokeOpacity}
          className="transition-all duration-100"
        />
        {custom && !disabled && (
          <circle
            cx={dotX}
            cy={dotY}
            r="4.5"
            fill="#F4F4F5"
            stroke="#09090B"
            strokeWidth="2"
            pointerEvents="none"
          />
        )}
      </g>
    );
  };

  const renderTriggerPill = (
    target: "LT" | "RT",
    box: { x: number; y: number; w: number; h: number; rx: number; tipX: number },
    value: number,
    pct: number,
    isProtected: boolean,
  ) => {
    const pressed = isPressed(target);
    const wizard = isWizardBtn(target);
    const selected = selectedTarget === target;
    const isHov = hovered === target;
    const custom = isCustom(target);
    const disabled = isDisabled(target);
    const fillW = (value / 255) * box.w;
    const clipId = target === "LT" ? "ltPillClip" : "rtPillClip";

    const borderStroke = pressed
      ? "#22C55E"
      : wizard
        ? "#F4F4F5"
        : selected
          ? "#F4F4F5"
          : disabled
            ? "rgba(239,68,68,0.6)"
            : isHov
              ? "rgba(255,255,255,0.32)"
              : "rgba(255,255,255,0.12)";

    return (
      <g key={target} className={cursorClass} {...hoverHandlers(target)}>
        <title>{`${TARGET_META[target].labelTr} — ${formatBindingSummary(bindings?.[target])}`}</title>

        {/* Connector stem down to physical trigger tip */}
        <line
          x1={box.tipX}
          y1={box.y + box.h}
          x2={box.tipX}
          y2={box.y + box.h + 14}
          stroke={pressed ? "#22C55E" : wizard ? "#F4F4F5" : "rgba(255,255,255,0.14)"}
          strokeWidth="1.4"
          strokeDasharray="2 2"
          pointerEvents="none"
        />

        {/* Wizard pulsing outer beacon */}
        {wizard && (
          <rect
            x={box.x - 5}
            y={box.y - 5}
            width={box.w + 10}
            height={box.h + 10}
            rx={box.rx + 3}
            fill="none"
            stroke="#F4F4F5"
            strokeWidth="2.4"
            className="animate-wizard-pulse"
            pointerEvents="none"
          />
        )}

        {/* Opaque technical pill base */}
        <rect
          x={box.x}
          y={box.y}
          width={box.w}
          height={box.h}
          rx={box.rx}
          fill={disabled ? "#1B1214" : "#121215"}
          stroke={borderStroke}
          strokeWidth={pressed || wizard || selected ? 2 : 1.2}
        />

        {/* Solid horizontal live gauge fill */}
        <g clipPath={`url(#${clipId})`} pointerEvents="none">
          <rect
            x={box.x}
            y={box.y}
            width={fillW}
            height={box.h}
            fill="#22C55E"
            opacity={value > 0 ? 0.92 : 0}
          />
        </g>

        {/* Label & tabular-nums percentage */}
        <text
          x={box.x + 20}
          y={box.y + 27}
          fontSize="15"
          fontWeight="600"
          fill={pct > 30 ? "#09090B" : disabled ? "#F87171" : "#F4F4F5"}
          pointerEvents="none"
        >
          {target}
        </text>
        <text
          x={box.x + box.w - 18}
          y={box.y + 27}
          textAnchor="end"
          fontSize="14"
          fontWeight="600"
          fontFamily="ui-monospace, SFMono-Regular, Menlo, monospace"
          style={{ fontVariantNumeric: "tabular-nums" }}
          fill={pct > 82 ? "#09090B" : pressed ? "#F4F4F5" : "#A1A1AA"}
          pointerEvents="none"
        >
          {pct}%
        </text>

        {/* Custom override indicator dot */}
        {custom && !disabled && (
          <circle
            cx={box.x + box.w - 4}
            cy={box.y + 4}
            r="4.5"
            fill="#F4F4F5"
            stroke="#09090B"
            strokeWidth="2"
            pointerEvents="none"
          />
        )}

        {/* Protected raw stuck trigger pill */}
        {isProtected && (
          <g
            transform={`translate(${target === "LT" ? box.x - 92 : box.x + box.w + 12}, ${box.y + 10})`}
            pointerEvents="none"
          >
            <rect
              x="0"
              y="0"
              width="80"
              height="24"
              rx="10"
              fill="#18181C"
              stroke="rgba(245, 158, 11, 0.5)"
              strokeWidth="1.2"
            />
            <text
              x="40"
              y="15.5"
              textAnchor="middle"
              fontSize="11.5"
              fontWeight="500"
              fill="#F59E0B"
            >
              Korumalı
            </text>
          </g>
        )}
      </g>
    );
  };

  const renderAxisArrow = (
    cx: number,
    cy: number,
    axis: "LeftX" | "LeftY" | "RightX" | "RightY",
    positive: boolean,
  ) => {
    let tx = cx;
    let ty = cy;
    let rot = 0;
    const offset = 78;
    if (axis === "LeftX" || axis === "RightX") {
      tx = positive ? cx + offset : cx - offset;
      rot = positive ? 0 : 180;
    } else {
      ty = positive ? cy - offset : cy + offset;
      rot = positive ? -90 : 90;
    }
    return (
      <g
        transform={`translate(${tx}, ${ty}) rotate(${rot})`}
        pointerEvents="none"
      >
        <g className="animate-wizard-pulse">
          <path
            d="M -15 -11 L 12 0 L -15 11 L -8 0 Z"
            fill="#22C55E"
            stroke="#F4F4F5"
            strokeWidth="1.5"
          />
        </g>
      </g>
    );
  };

  const renderStick = (
    stickTarget: "LeftStick" | "RightStick",
    clickTarget: "L3" | "R3",
    coord: { cx: number; cy: number; rCap: number; rTravel: number },
    offX: number,
    offY: number,
    deflected: boolean,
    wizardAxis: boolean,
  ) => {
    const l3Pressed = isPressed(clickTarget);
    const wizardClick = isWizardBtn(clickTarget);
    const stickSelected = selectedTarget === stickTarget;
    const clickSelected = selectedTarget === clickTarget;
    const stickHovered = hovered === stickTarget || hovered === clickTarget;
    const clickCustom = isCustom(clickTarget);
    const clickDisabled = isDisabled(clickTarget);

    const showReticle =
      deflected || l3Pressed || stickSelected || wizardAxis || stickHovered;
    const showClickChip =
      interactive &&
      (stickHovered || clickSelected || wizardClick || clickCustom || clickDisabled);

    return (
      <g key={stickTarget}>
        {/* Main stick well hit area */}
        <g className={cursorClass} {...hoverHandlers(stickTarget)}>
          <title>
            {stickTarget === "LeftStick"
              ? "Sol Analog Çubuğu (İnce ayar için tıkla)"
              : "Sağ Analog Çubuğu (İnce ayar için tıkla)"}
          </title>

          {/* Crisp outer press ring on L3/R3 press */}
          {l3Pressed && (
            <circle
              cx={coord.cx}
              cy={coord.cy}
              r={coord.rCap + 4}
              fill="none"
              stroke="#F4F4F5"
              strokeWidth="1.4"
              strokeOpacity="0.85"
              pointerEvents="none"
            />
          )}

          {/* Crisp pulsing wizard ring for axis or L3/R3 step */}
          {(wizardAxis || wizardClick) && (
            <circle
              cx={coord.cx}
              cy={coord.cy}
              r={coord.rCap + 10}
              fill="none"
              stroke="#F4F4F5"
              strokeWidth="2.4"
              className="animate-wizard-pulse"
              pointerEvents="none"
            />
          )}

          {/* Interactive rim overlay */}
          <circle
            cx={coord.cx}
            cy={coord.cy}
            r={coord.rCap}
            fill={
              l3Pressed
                ? "rgba(34, 197, 94, 0.22)"
                : wizardClick || wizardAxis
                  ? "rgba(244, 244, 245, 0.1)"
                  : stickSelected || clickSelected
                    ? "rgba(244, 244, 245, 0.1)"
                    : stickHovered
                      ? "rgba(244, 244, 245, 0.06)"
                      : "transparent"
            }
            stroke={
              l3Pressed
                ? "#22C55E"
                : wizardClick || wizardAxis
                  ? "#22C55E"
                  : stickSelected || clickSelected
                    ? "#F4F4F5"
                    : stickHovered
                      ? "rgba(255, 255, 255, 0.4)"
                      : "transparent"
            }
            strokeWidth={
              l3Pressed || wizardClick || wizardAxis
                ? 2.8
                : stickSelected || clickSelected
                  ? 2.4
                  : stickHovered
                    ? 1.6
                    : 0
            }
            className="transition-all duration-100"
          />

          {/* Clean technical crosshair & live stick puck */}
          {showReticle && (
            <g pointerEvents="none">
              <circle
                cx={coord.cx}
                cy={coord.cy}
                r={coord.rTravel + 8}
                fill="none"
                stroke="rgba(255,255,255,0.16)"
                strokeWidth="1"
                strokeDasharray="2 3"
              />
              <line
                x1={coord.cx - (coord.rTravel + 8)}
                y1={coord.cy}
                x2={coord.cx + (coord.rTravel + 8)}
                y2={coord.cy}
                stroke="rgba(255,255,255,0.14)"
                strokeWidth="1"
              />
              <line
                x1={coord.cx}
                y1={coord.cy - (coord.rTravel + 8)}
                x2={coord.cx}
                y2={coord.cy + (coord.rTravel + 8)}
                stroke="rgba(255,255,255,0.14)"
                strokeWidth="1"
              />
              {deflected && (
                <line
                  x1={coord.cx}
                  y1={coord.cy}
                  x2={coord.cx + offX}
                  y2={coord.cy + offY}
                  stroke="#22C55E"
                  strokeWidth="2"
                  strokeLinecap="round"
                  opacity="0.85"
                />
              )}
              <g transform={`translate(${coord.cx + offX}, ${coord.cy + offY})`}>
                <circle
                  cx="0"
                  cy="0"
                  r={l3Pressed ? 14 : deflected ? 10 : 7}
                  fill={l3Pressed || deflected ? "#22C55E" : "#18181C"}
                  fillOpacity={l3Pressed ? 0.5 : deflected ? 0.35 : 0.85}
                  stroke={l3Pressed || deflected ? "#22C55E" : "#F4F4F5"}
                  strokeWidth="2"
                />
                <circle cx="0" cy="0" r="3" fill="#F4F4F5" />
              </g>
            </g>
          )}
        </g>

        {/* Unobtrusive L3 / R3 chip */}
        {showClickChip && (
          <g
            className={cursorClass}
            {...hoverHandlers(clickTarget)}
            onClick={(e) => {
              e.stopPropagation();
              handleClick(clickTarget);
            }}
          >
            <title>{`${TARGET_META[clickTarget].labelTr} — ${formatBindingSummary(bindings?.[clickTarget])}`}</title>
            <rect
              x={coord.cx - 22}
              y={coord.cy + coord.rCap - 14}
              width="44"
              height="24"
              rx="10"
              fill={
                l3Pressed
                  ? "#22C55E"
                  : wizardClick
                    ? "#22C55E"
                    : clickSelected
                      ? "#F4F4F5"
                      : clickDisabled
                        ? "#1B1214"
                        : "#121215"
              }
              stroke={
                l3Pressed || wizardClick
                  ? "#22C55E"
                  : clickSelected
                    ? "#F4F4F5"
                    : clickDisabled
                      ? "#EF4444"
                      : clickCustom
                        ? "#F4F4F5"
                        : "rgba(255,255,255,0.22)"
              }
              strokeWidth="1.4"
            />
            <text
              x={coord.cx}
              y={coord.cy + coord.rCap + 2}
              textAnchor="middle"
              fontSize="11.5"
              fontWeight="600"
              fill={
                l3Pressed || wizardClick || clickSelected
                  ? "#09090B"
                  : clickDisabled
                    ? "#F87171"
                    : "#F4F4F5"
              }
              pointerEvents="none"
            >
              {clickTarget}
            </text>
          </g>
        )}
      </g>
    );
  };

  return (
    <div className={`relative w-full select-none ${className}`}>
      <svg
        viewBox="0 0 986 762"
        className="h-auto w-full"
        role="img"
        aria-label="Xbox 3D Stüdyo Kontrolcü Görünümü"
      >
        <defs>
          <filter id="padDropShadow" x="-10%" y="-10%" width="120%" height="125%">
            <feDropShadow
              dx="0"
              dy="16"
              stdDeviation="16"
              floodColor="#000000"
              floodOpacity="0.6"
            />
          </filter>
          <clipPath id="ltPillClip">
            <rect
              x={COORDS.LT.x}
              y={COORDS.LT.y}
              width={COORDS.LT.w}
              height={COORDS.LT.h}
              rx={COORDS.LT.rx}
            />
          </clipPath>
          <clipPath id="rtPillClip">
            <rect
              x={COORDS.RT.x}
              y={COORDS.RT.y}
              width={COORDS.RT.w}
              height={COORDS.RT.h}
              rx={COORDS.RT.rx}
            />
          </clipPath>
        </defs>

        {/* ======================== PHOTOREALISTIC 3D STUDIO RENDER ======================== */}
        <image
          href={xboxController3d}
          x="0"
          y="0"
          width="986"
          height="731"
          preserveAspectRatio="xMidYMid meet"
          filter="url(#padDropShadow)"
        />

        {/* ======================== FLOATING LT / RT TRIGGER GAUGES ======================== */}
        {renderTriggerPill("LT", COORDS.LT, outLt, ltPct, ignoreRawLt)}
        {renderTriggerPill("RT", COORDS.RT, outRt, rtPct, ignoreRawRt)}

        {/* ======================== LB / RB SHOULDER BUMPERS ======================== */}
        {renderBumper("LB", COORDS.LB, 326, 86)}
        {renderBumper("RB", COORDS.RB, 660, 86)}

        {/* ======================== CENTER CLUSTER: GUIDE / BACK / START ======================== */}
        {renderCircleButton("Guide", COORDS.Guide.cx, COORDS.Guide.cy, COORDS.Guide.r)}
        {renderCircleButton("Back", COORDS.Back.cx, COORDS.Back.cy, COORDS.Back.r)}
        {renderCircleButton("Start", COORDS.Start.cx, COORDS.Start.cy, COORDS.Start.r)}

        {/* ======================== ABXY FACE BUTTONS ======================== */}
        {renderCircleButton("Y", COORDS.Y.cx, COORDS.Y.cy, COORDS.Y.r)}
        {renderCircleButton("B", COORDS.B.cx, COORDS.B.cy, COORDS.B.r)}
        {renderCircleButton("A", COORDS.A.cx, COORDS.A.cy, COORDS.A.r)}
        {renderCircleButton("X", COORDS.X.cx, COORDS.X.cy, COORDS.X.r)}

        {/* ======================== HYBRID D-PAD ARMS ======================== */}
        {renderDpadArm("DpadUp", COORDS.Dpad.up)}
        {renderDpadArm("DpadDown", COORDS.Dpad.down)}
        {renderDpadArm("DpadLeft", COORDS.Dpad.left)}
        {renderDpadArm("DpadRight", COORDS.Dpad.right)}

        {/* ======================== ANALOG STICKS (LS/L3 & RS/R3) ======================== */}
        {renderStick(
          "LeftStick",
          "L3",
          COORDS.LS,
          lxOffset,
          lyOffset,
          leftStickDeflected,
          isWizardLeftStick,
        )}
        {renderStick(
          "RightStick",
          "R3",
          COORDS.RS,
          rxOffset,
          ryOffset,
          rightStickDeflected,
          isWizardRightStick,
        )}

        {/* Directional Wizard Arrows for Analog Stick Steps */}
        {highlightWizardTarget?.type === "Axis" &&
          (highlightWizardTarget.axis === "LeftX" ||
            highlightWizardTarget.axis === "LeftY") &&
          renderAxisArrow(
            COORDS.LS.cx,
            COORDS.LS.cy,
            highlightWizardTarget.axis,
            highlightWizardTarget.positive,
          )}
        {highlightWizardTarget?.type === "Axis" &&
          (highlightWizardTarget.axis === "RightX" ||
            highlightWizardTarget.axis === "RightY") &&
          renderAxisArrow(
            COORDS.RS.cx,
            COORDS.RS.cy,
            highlightWizardTarget.axis,
            highlightWizardTarget.positive,
          )}

        {/* Interactive target readout */}
        {interactive && (
          <text
            x="493"
            y="750"
            textAnchor="middle"
            fontSize="14"
            fontWeight="500"
            fill={hovered ? "#F4F4F5" : "#71717A"}
          >
            {hovered
              ? hovered === "LeftStick"
                ? "Sol Analog — ayarlamak için tıkla"
                : hovered === "RightStick"
                  ? "Sağ Analog — ayarlamak için tıkla"
                  : `${TARGET_META[hovered].labelTr} (${formatBindingSummary(bindings?.[hovered])})`
              : "Ayarlamak için bir tuş, tetik veya analog seçin"}
          </text>
        )}
      </svg>
    </div>
  );
};
