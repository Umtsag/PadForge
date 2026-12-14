import React, { useEffect, useRef, useState } from "react";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { isTauriRuntime } from "../lib/api";

interface TitlebarProps {
  onMaximizedChange?: (maximized: boolean) => void;
}

export const Titlebar: React.FC<TitlebarProps> = ({ onMaximizedChange }) => {
  const [isMaximized, setIsMaximized] = useState(false);
  const syncSeqRef = useRef(0);

  useEffect(() => {
    if (!isTauriRuntime()) return;

    let active = true;
    let unlistenResize: (() => void) | null = null;
    let resizeRaf: number | null = null;

    const syncMaximized = async () => {
      const seq = ++syncSeqRef.current;
      try {
        const win = getCurrentWindow();
        const maximized = await win.isMaximized();
        if (!active || seq !== syncSeqRef.current) return;
        setIsMaximized(maximized);
        onMaximizedChange?.(maximized);
      } catch {
        // Ignore outside Tauri or permission errors
      }
    };

    const scheduleSync = () => {
      if (resizeRaf !== null) return;
      resizeRaf = requestAnimationFrame(() => {
        resizeRaf = null;
        void syncMaximized();
      });
    };

    void syncMaximized();

    try {
      const win = getCurrentWindow();
      void win
        .onResized(() => {
          scheduleSync();
        })
        .then((unlisten) => {
          if (!active) {
            unlisten();
          } else {
            unlistenResize = unlisten;
          }
        })
        .catch(() => {
          // Ignore listener registration errors in non-Tauri preview
        });
    } catch {
      // Ignore outside Tauri
    }

    return () => {
      active = false;
      if (resizeRaf !== null) cancelAnimationFrame(resizeRaf);
      if (unlistenResize) unlistenResize();
    };
  }, [onMaximizedChange]);

  const handleMinimize = async () => {
    if (!isTauriRuntime()) return;
    try {
      await getCurrentWindow().minimize();
    } catch {
      // Ignore
    }
  };

  const handleToggleMaximize = async () => {
    if (!isTauriRuntime()) {
      setIsMaximized((prev) => {
        const next = !prev;
        onMaximizedChange?.(next);
        return next;
      });
      return;
    }
    const seq = ++syncSeqRef.current;
    try {
      const win = getCurrentWindow();
      await win.toggleMaximize();
      const maximized = await win.isMaximized();
      if (seq !== syncSeqRef.current) return;
      setIsMaximized(maximized);
      onMaximizedChange?.(maximized);
    } catch {
      // Ignore
    }
  };

  const handleClose = async () => {
    if (!isTauriRuntime()) return;
    try {
      await getCurrentWindow().close();
    } catch {
      // Ignore
    }
  };

  return (
    <header className="relative z-[70] flex h-8 w-full shrink-0 select-none items-center justify-between border-b border-white/[0.06] bg-[#09090B]">
      {/* Drag region: left identity + empty center */}
      <div
        data-tauri-drag-region
        className="flex h-full min-w-0 flex-1 items-center gap-2 pl-3"
      >
        <svg
          width="14"
          height="14"
          viewBox="0 0 24 24"
          fill="none"
          aria-hidden="true"
          className="pointer-events-none shrink-0 text-[#F4F4F5]"
        >
          <path
            d="M6.5 8.5h11a3.5 3.5 0 0 1 3.4 4.3l-.9 3.6a2.4 2.4 0 0 1-4.1 1l-1.5-1.6a1.5 1.5 0 0 0-1.1-.5h-2.6a1.5 1.5 0 0 0-1.1.5l-1.5 1.6a2.4 2.4 0 0 1-4.1-1l-.9-3.6a3.5 3.5 0 0 1 3.4-4.3Z"
            fill="currentColor"
          />
          <circle cx="15.5" cy="12" r="1.1" fill="#09090B" />
          <circle cx="17.5" cy="13.8" r="1.1" fill="#09090B" />
          <path
            d="M7.5 12h3M9 10.5v3"
            stroke="#09090B"
            strokeWidth="1.6"
            strokeLinecap="round"
          />
        </svg>
        <span className="pointer-events-none text-[12px] font-medium tracking-[-0.01em] text-[#F4F4F5]">
          PadForge
        </span>
      </div>

      {/* Windows 10/11 native window controls (MUST NOT have data-tauri-drag-region) */}
      <div className="flex h-full shrink-0 items-center">
        <button
          type="button"
          onClick={() => void handleMinimize()}
          aria-label="Küçült"
          title="Küçült"
          className="flex h-full w-[46px] items-center justify-center text-zinc-400 transition-colors hover:bg-white/[0.07] hover:text-[#F4F4F5] active:opacity-80"
        >
          <svg
            width="10"
            height="10"
            viewBox="0 0 10 10"
            fill="none"
            aria-hidden="true"
          >
            <path d="M1 5.5h8" stroke="currentColor" strokeWidth="1" />
          </svg>
        </button>

        <button
          type="button"
          onClick={() => void handleToggleMaximize()}
          aria-label={isMaximized ? "Önceki boyut" : "Ekranı kapla"}
          title={isMaximized ? "Önceki boyut" : "Ekranı kapla"}
          className="flex h-full w-[46px] items-center justify-center text-zinc-400 transition-colors hover:bg-white/[0.07] hover:text-[#F4F4F5] active:opacity-80"
        >
          {isMaximized ? (
            <svg
              width="10"
              height="10"
              viewBox="0 0 10 10"
              fill="none"
              aria-hidden="true"
            >
              <path
                d="M1.5 3.5h5v5h-5v-5Z"
                stroke="currentColor"
                strokeWidth="1"
              />
              <path
                d="M3.5 3.5V1.5h5v5h-2"
                stroke="currentColor"
                strokeWidth="1"
              />
            </svg>
          ) : (
            <svg
              width="10"
              height="10"
              viewBox="0 0 10 10"
              fill="none"
              aria-hidden="true"
            >
              <rect
                x="1.5"
                y="1.5"
                width="7"
                height="7"
                stroke="currentColor"
                strokeWidth="1"
              />
            </svg>
          )}
        </button>

        <button
          type="button"
          onClick={() => void handleClose()}
          aria-label="Kapat"
          title="Kapat"
          className="flex h-full w-[46px] items-center justify-center text-zinc-400 transition-colors hover:bg-[#C42B1C] hover:text-white active:opacity-80"
        >
          <svg
            width="10"
            height="10"
            viewBox="0 0 10 10"
            fill="none"
            aria-hidden="true"
          >
            <path
              d="M1.5 1.5l7 7M8.5 1.5l-7 7"
              stroke="currentColor"
              strokeWidth="1"
            />
          </svg>
        </button>
      </div>
    </header>
  );
};
