import { useLayoutEffect, useState } from 'react';
import Box from '@mui/material/Box';
import { useDocumentKey } from './document-key.mjs';

// The parts of the Prototypes page that the viewer (Prototypes.jsx) and the compare view (PrototypeCompare.jsx) draw the same way ("The page" in
// docs/design/prototypes.md): the size of a box, and the device frame (the bezel of a phone or tablet, the window of a desktop) around a screen, drawn at the
// real CSS size of the device and scaled to fit. What goes inside the frame (the sandboxed iframes, the pins) is the caller's.

// The size of an element, kept up to date with a ResizeObserver.
export function useSize(ref) {
  const [size, setSize] = useState({ width: 0, height: 0 });
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return undefined;
    const read = () => setSize(previous => (previous.width === el.clientWidth && previous.height === el.clientHeight ? previous : { width: el.clientWidth, height: el.clientHeight }));
    read();
    const watch = new ResizeObserver(read);
    watch.observe(el);
    return () => watch.disconnect();
  });
  return size;
}

// A screen's iframe: sandboxed (no allow-same-origin, no forms, no popups, no top navigation), the CSP of the srcdoc allows no network, a new element for
// every document (document-key.mjs). Every iframe of a screen is drawn with this (test/h5-proto-screen-frame.test.js).
export function ScreenDocument({ srcDoc, ref, ...props }) {
  return <iframe key={useDocumentKey(srcDoc)} ref={ref} sandbox="allow-scripts" srcDoc={srcDoc} {...props} />;
}

// `frame`: frameOf() of prototypes-model.mjs; `scale`: fitScale(); `name`: the window title of a desktop frame; `boxSx`: more style for the box of the screen
// (the keyframes of the viewer's slide); children: what is drawn inside the screen box, which is `frame.width` x `frame.height` CSS px.
export function DeviceFrame({ frame, scale, name = '', boxSx = null, screenRef = null, children }) {
  const desktop = frame.device === 'desktop';
  return (
    <Box sx={{ position: 'relative', flex: '0 0 auto', width: frame.outerWidth * scale, height: frame.outerHeight * scale }}>
      <Box className="h5-proto-frame" data-device={frame.device} data-scale={scale.toFixed(3)} data-width={frame.width} data-height={frame.height}
        sx={{ position: 'absolute', left: 0, top: 0, width: frame.outerWidth, height: frame.outerHeight, transform: `scale(${scale})`, transformOrigin: '0 0', boxSizing: 'border-box', bgcolor: desktop ? '#e6e8eb' : '#15181c',
          borderRadius: `${frame.rounded}px`, boxShadow: '0 8px 24px rgba(0,0,0,0.45)', border: desktop ? '1px solid rgba(0,0,0,0.35)' : 'none' }}>
        {desktop ? (
          <Box className="h5-proto-window-bar" aria-hidden="true" sx={{ height: frame.bar, display: 'flex', alignItems: 'center', gap: '6px', px: '12px', borderBottom: '1px solid rgba(0,0,0,0.12)' }}>
            {['#ff5f57', '#febc2e', '#28c840'].map(color => <Box key={color} sx={{ width: 10, height: 10, borderRadius: '50%', bgcolor: color }} />)}
            <Box translate="no" sx={{ flex: 1, textAlign: 'center', color: 'rgba(0,0,0,0.55)', font: '12px/1 system-ui, sans-serif', pr: '40px' }}>{name}</Box>
          </Box>
        ) : null}
        <Box ref={screenRef} className="h5-proto-screen-box" sx={{ position: 'absolute', left: frame.edge, top: frame.edge + frame.bar, width: frame.width, height: frame.height, overflow: 'hidden', bgcolor: '#fff', borderRadius: desktop ? '0 0 8px 8px' : `${frame.rounded - frame.edge}px`, ...(boxSx || {}) }}>
          {children}
        </Box>
      </Box>
    </Box>
  );
}
