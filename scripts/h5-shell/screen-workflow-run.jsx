// The chunk of the Run dialog of a browser workflow (lazy-screens.jsx `openWorkflowRun`; WorkflowRun.jsx): loaded the first time it opens. It mounts the
// dialog in a root of its own and takes it away when its closing animation ends; one dialog at a time.
//
// shell-core.mjs is imported only to keep the first screen's modules in one shared chunk (see there).
import './shell-core.mjs';
import { createRoot } from 'react-dom/client';
import { ThemeProvider } from '@mui/material/styles';
import { WorkflowRunDialog } from './WorkflowRun.jsx';
import { theme } from './theme.mjs';

let showing = false;

// `options`: { workflow } or { session } (WorkflowRun.jsx). Returns at once; the dialog lives until it closes.
export function runWorkflowDialog(ui, options) {
  if (showing) return;
  showing = true;
  const host = document.createElement('div');
  host.id = 'h5-workflow-run-root';
  document.body.appendChild(host);
  const root = createRoot(host);
  const exited = () => {
    root.unmount();
    host.remove();
    showing = false;
    const active = document.activeElement;
    if ((!active || active === document.body) && ui.actions && ui.actions.focusTerminal) ui.actions.focusTerminal();
  };
  root.render(<ThemeProvider theme={theme}><WorkflowRunDialog ui={ui} options={options || {}} onExited={exited} /></ThemeProvider>);
}
