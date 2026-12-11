/**
 * [SHARED CORE FILE - TEAM COORDINATION REQUIRED]
 * Used by BOTH DBSense Business and DBSense AI.
 * STOP AND WARN YOUR TEAMMATES before modifying this file so no merge conflicts or breaking changes occur.
 */
import React, { useEffect, useId, useMemo, useRef, useState } from 'react';
import mermaid from 'mermaid';
import { AlertTriangle, ChevronDown, ChevronRight, RefreshCw } from 'lucide-react';

let initializedTheme = null;

function ensureMermaidInitialized(theme) {
  if (initializedTheme === theme) return;
  mermaid.initialize({
    startOnLoad: false,
    theme,
    securityLevel: 'loose',
    fontFamily: 'inherit',
    suppressErrorRendering: true
  });
  initializedTheme = theme;
}

function normalizeMermaidInput(raw) {
  if (!raw || typeof raw !== 'string') return '';
  let text = raw.replace(/\r\n/g, '\n').trim();
  const fenceMatch = text.match(/^```(?:mermaid)?\s*([\s\S]*?)\s*```$/i);
  if (fenceMatch) {
    text = fenceMatch[1].trim();
  }
  return text;
}

function detectDiagramType(code) {
  if (!code) return 'unknown';
  const firstLine = code.split('\n').find(l => l.trim().length > 0)?.trim() || '';
  const firstToken = firstLine.split(/\s+/)[0] || 'unknown';
  return firstToken.replace(/[^a-zA-Z0-9_-]/g, '') || 'unknown';
}

function formatFriendlyError(err) {
  const msg = String(err?.message || err?.str || err || 'Invalid Mermaid syntax');
  const firstLine = msg.split('\n').find(l => l.trim().length > 0) || msg;
  return firstLine.length > 180 ? `${firstLine.slice(0, 177)}...` : firstLine;
}

export default function Mermaid({ chart, onRetry }) {
  const uid = useId().replace(/[^a-zA-Z0-9_-]/g, '');
  const renderCounterRef = useRef(0);
  const [svg, setSvg] = useState('');
  const [errorInfo, setErrorInfo] = useState(null);
  const [isRendering, setIsRendering] = useState(false);
  const [showRaw, setShowRaw] = useState(false);
  const [attempt, setAttempt] = useState(0);

  const normalizedChart = useMemo(() => normalizeMermaidInput(chart), [chart]);
  const diagramType = useMemo(() => detectDiagramType(normalizedChart), [normalizedChart]);

  useEffect(() => {
    let cancelled = false;

    if (!normalizedChart) {
      setSvg('');
      setErrorInfo({
        diagramType: 'empty',
        message: 'No diagram definition was generated.'
      });
      setIsRendering(false);
      return () => { cancelled = true; };
    }

    const runRender = async () => {
      setIsRendering(true);
      setErrorInfo(null);
      setSvg('');

      const isDark = !document.documentElement.classList.contains('theme-cream');
      ensureMermaidInitialized(isDark ? 'dark' : 'default');

      renderCounterRef.current += 1;
      const renderId = `mermaid_${uid || 'diag'}_${renderCounterRef.current}`;

      try {
        // Validate syntax before attempting SVG rendering
        await mermaid.parse(normalizedChart);
      } catch (parseErr) {
        if (cancelled) return;
        console.error('Mermaid syntax validation failed:', {
          diagramType,
          error: parseErr?.message || parseErr,
          rawMermaid: normalizedChart
        });
        setErrorInfo({
          diagramType,
          message: formatFriendlyError(parseErr)
        });
        setIsRendering(false);
        return;
      }

      try {
        const result = await mermaid.render(renderId, normalizedChart);
        if (cancelled) return;
        if (result?.svg && !result.svg.includes('Syntax error in text')) {
          setSvg(result.svg);
        } else {
          throw new Error('Mermaid produced an empty or syntax-error SVG');
        }
      } catch (renderErr) {
        if (cancelled) return;
        console.error('Mermaid render error:', {
          diagramType,
          error: renderErr?.message || renderErr,
          rawMermaid: normalizedChart
        });
        setErrorInfo({
          diagramType,
          message: formatFriendlyError(renderErr)
        });
      } finally {
        const orphan = document.getElementById(renderId);
        if (orphan && orphan.parentNode === document.body) {
          orphan.remove();
        }
        if (!cancelled) {
          setIsRendering(false);
        }
      }
    };

    runRender();

    return () => {
      cancelled = true;
    };
  }, [normalizedChart, diagramType, uid, attempt]);

  const handleRetry = () => {
    if (typeof onRetry === 'function') {
      onRetry();
    } else {
      setAttempt(a => a + 1);
    }
  };

  if (errorInfo) {
    return (
      <div className="my-6 p-4 rounded-xl border border-amber-500/30 bg-amber-500/10 text-left space-y-3">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="flex items-start gap-2.5">
            <AlertTriangle className="w-5 h-5 text-amber-400 shrink-0 mt-0.5" />
            <div>
              <p className="text-sm font-semibold text-amber-200">
                Diagram could not be rendered ({errorInfo.diagramType})
              </p>
              <p className="text-xs text-gray-300 mt-0.5">{errorInfo.message}</p>
            </div>
          </div>
          <button
            type="button"
            onClick={handleRetry}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-white/10 hover:bg-white/15 border border-white/15 text-xs font-semibold text-white transition-colors"
          >
            <RefreshCw className="w-3.5 h-3.5" />
            Retry Diagram
          </button>
        </div>

        {normalizedChart && (
          <div>
            <button
              type="button"
              onClick={() => setShowRaw(s => !s)}
              className="inline-flex items-center gap-1 text-[11px] font-medium text-gray-400 hover:text-gray-200 transition-colors"
            >
              {showRaw ? <ChevronDown className="w-3.5 h-3.5" /> : <ChevronRight className="w-3.5 h-3.5" />}
              Developer Debug: Raw Mermaid Definition
            </button>
            {showRaw && (
              <pre className="mt-2 p-3 rounded-lg bg-dark-950/90 border border-white/10 text-[11px] font-mono text-gray-300 overflow-x-auto whitespace-pre-wrap">
                {normalizedChart}
              </pre>
            )}
          </div>
        )}
      </div>
    );
  }

  return (
    <div className="flex justify-center items-center my-8 p-4 bg-dark-900/50 rounded-xl border border-white/5 overflow-x-auto custom-scrollbar min-h-[100px]">
      {isRendering && !svg ? (
        <span className="text-xs text-gray-400 flex items-center gap-2">
          <RefreshCw className="w-3.5 h-3.5 animate-spin" /> Validating & rendering diagram...
        </span>
      ) : (
        <div
          className="w-full flex justify-center"
          dangerouslySetInnerHTML={{ __html: svg }}
        />
      )}
    </div>
  );
}
