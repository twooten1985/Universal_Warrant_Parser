import React, { useLayoutEffect, useRef, useState } from 'react';

/**
 * Gives a recharts chart explicit pixel dimensions. ResponsiveContainer measured
 * -1 x -1 while its tab or report panel was hidden and logged
 * "The width(-1) and height(-1) of chart should be greater than 0".
 * Here the chart is only drawn once the box has a real size.
 */
export default function SizedChart({
  minHeight = 200,
  children,
}: {
  minHeight?: number;
  children: (size: { width: number; height: number }) => React.ReactNode;
}) {
  const ref = useRef<HTMLDivElement | null>(null);
  const [size, setSize] = useState<{ width: number; height: number }>({ width: 0, height: 0 });
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const measure = () => {
      const rect = el.getBoundingClientRect();
      const width = Math.floor(rect.width);
      const height = Math.max(minHeight, Math.floor(rect.height));
      setSize(prev => (prev.width === width && prev.height === height ? prev : { width, height }));
    };
    measure();
    if (typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(measure);
    observer.observe(el);
    return () => observer.disconnect();
  }, [minHeight]);
  return (
    <div ref={ref} style={{ width: '100%', height: '100%', minHeight }}>
      {size.width > 0 && size.height > 0 ? children(size) : null}
    </div>
  );
}
