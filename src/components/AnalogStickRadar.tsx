import React from "react";

interface AnalogStickRadarProps {
  title: string;
  rawX: number;
  rawY: number;
  outX: number;
  outY: number;
  deadzonePct: number;
  size?: number;
  onClick?: () => void;
  selected?: boolean;
}

export const AnalogStickRadar: React.FC<AnalogStickRadarProps> = ({
  title,
  rawX,
  rawY,
  outX,
  outY,
  deadzonePct,
  size = 144,
  onClick,
  selected = false,
}) => {
  const half = size / 2;
  const radius = half - 12;

  const norm = (v: number) => Math.max(-1, Math.min(1, v / 32767));
  const rx = half + norm(rawX) * radius;
  const ry = half - norm(rawY) * radius;
  const ox = half + norm(outX) * radius;
  const oy = half - norm(outY) * radius;
  const dzRadius = (Math.max(0, Math.min(50, deadzonePct)) / 100) * radius;

  return (
    <div
      onClick={onClick}
      className={`group flex min-w-0 flex-col items-center rounded-xl border p-2.5 transition-colors ${
        onClick ? "cursor-pointer active:scale-[0.99]" : ""
      } ${
        selected
          ? "border-white/30 bg-[#18181C]"
          : "border-white/[0.07] bg-[#121215] hover:border-white/[0.15]"
      }`}
    >
      <div className="mb-2 flex w-full items-center justify-between gap-1.5">
        <span className="truncate text-xs font-medium tracking-tight text-[#F4F4F5]">
          {title}
        </span>
        <span className="shrink-0 rounded-md border border-white/[0.06] bg-[#18181C] px-1.5 py-0.5 text-[10px] font-medium tabular-nums text-zinc-400">
          ÖB %{deadzonePct}
        </span>
      </div>

      <svg
        width={size}
        height={size}
        viewBox={`0 0 ${size} ${size}`}
        style={{ maxWidth: size }}
        className="h-auto w-full overflow-visible"
      >
        {/* Outer well */}
        <circle
          cx={half}
          cy={half}
          r={radius}
          fill="#09090B"
          stroke="rgba(255,255,255,0.1)"
          strokeWidth="1"
        />
        {/* 50% reference ring */}
        <circle
          cx={half}
          cy={half}
          r={radius * 0.5}
          fill="none"
          stroke="rgba(255,255,255,0.05)"
          strokeDasharray="2 3"
          strokeWidth="1"
        />
        {/* Crosshair */}
        <line
          x1={half - radius}
          y1={half}
          x2={half + radius}
          y2={half}
          stroke="rgba(255,255,255,0.07)"
          strokeWidth="1"
        />
        <line
          x1={half}
          y1={half - radius}
          x2={half}
          y2={half + radius}
          stroke="rgba(255,255,255,0.07)"
          strokeWidth="1"
        />
        {/* Deadzone ring */}
        {dzRadius > 1 && (
          <circle
            cx={half}
            cy={half}
            r={dzRadius}
            fill="rgba(245, 158, 11, 0.08)"
            stroke="#F59E0B"
            strokeOpacity="0.55"
            strokeWidth="1"
            strokeDasharray="2 2"
          />
        )}
        {/* Vector line from center to virtual output */}
        <line
          x1={half}
          y1={half}
          x2={ox}
          y2={oy}
          stroke="rgba(244, 244, 245, 0.35)"
          strokeWidth="1.25"
        />
        {/* Raw ghost dot */}
        <circle
          cx={rx}
          cy={ry}
          r="4"
          fill="rgba(161, 161, 170, 0.28)"
          stroke="rgba(161, 161, 170, 0.7)"
          strokeWidth="1"
        />
        {/* Virtual output dot */}
        <circle
          cx={ox}
          cy={oy}
          r="5"
          fill="#22C55E"
          stroke="#09090B"
          strokeWidth="1.5"
        />
      </svg>

      <div className="mt-2.5 flex w-full flex-col gap-1 text-[10px]">
        <div className="flex items-center justify-between gap-1 rounded-md border border-white/[0.06] bg-[#0E0E11] px-2 py-1">
          <span className="text-zinc-500">X</span>
          <span className="font-mono font-medium tabular-nums text-[#F4F4F5]">
            {outX}
          </span>
        </div>
        <div className="flex items-center justify-between gap-1 rounded-md border border-white/[0.06] bg-[#0E0E11] px-2 py-1">
          <span className="text-zinc-500">Y</span>
          <span className="font-mono font-medium tabular-nums text-[#F4F4F5]">
            {outY}
          </span>
        </div>
      </div>
    </div>
  );
};
