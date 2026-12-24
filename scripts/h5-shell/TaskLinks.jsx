// The web links of the shown task on the page ("The page" in docs/design/task-links.md): the computer's link bar under the session header, the
// phone's Links button of the header, the Links menu and a link's own menu. h5.js publishes `state.taskLinks` ({ ref, title, ok, hint, links }) and
// owns every request; the dialog and the phone's sheet are in the lazy chunk (screen-task-links.jsx).
import { useCallback, useLayoutEffect, useRef, useState } from 'react';
import Box from '@mui/material/Box';
import ButtonBase from '@mui/material/ButtonBase';
import Divider from '@mui/material/Divider';
import IconButton from '@mui/material/IconButton';
import ListItemIcon from '@mui/material/ListItemIcon';
import ListItemText from '@mui/material/ListItemText';
import Menu from '@mui/material/Menu';
import MenuItem from '@mui/material/MenuItem';
import { useTheme } from '@mui/material/styles';
import { keep, named, t } from './common.jsx';
import { copyText } from './copy-text.mjs';
import { Icon } from './Icons.jsx';
import { overlay } from './overlay.mjs';
import { shallowEqual } from './store.mjs';
import { TOUCH } from './theme.mjs';
import { useStore } from './use-store.mjs';
import { fitCount } from './task-links-model.mjs';
import { usePressMenu } from './use-press-menu.mjs';

export const hostOf = url => (window.TaskLink ? window.TaskLink.host(url) : '');

// The icon of a link: the link icon, or for a page of this T-Agent a small "T" tile in the primary colour.
export function LinkGlyph({ own, size = 14 }) {
  return own ? (
    <Box component="span" aria-hidden="true" className="h5-tasklink-own" sx={{ flex: '0 0 auto', width: size, height: size, boxSizing: 'border-box', border: 1, borderColor: 'primary.main', color: 'primary.main', borderRadius: '3px', display: 'inline-flex', alignItems: 'center', justifyContent: 'center', fontSize: Math.round(size * 0.65), lineHeight: 1, fontWeight: 700 }}>T</Box>
  ) : (
    <Box component="span" aria-hidden="true" sx={{ flex: '0 0 auto', display: 'inline-flex' }}><Icon name="link" size={size} /></Box>
  );
}

// The props of a real link: a plain click opens it through h5.js (an own page in place), a modified or middle click keeps the browser's behaviour.
export const anchorProps = (ui, ref, link) => ({
  component: 'a', href: link.url, target: '_blank', rel: 'noopener noreferrer', draggable: false,
  onClick: event => ui.actions.openTaskLink(ref, link.url, event),
});
// A right click or a long press: the link's own menu at that place.
export function useLinkMenu(ui, ref, link) {
  const at = useRef(null);
  const press = usePressMenu(element => {
    const box = element.getBoundingClientRect();
    ui.set({ linkMenu: { ref, id: link.id, top: at.current ? at.current.y : box.bottom, left: at.current ? at.current.x : box.left } });
    at.current = null;
  });
  return {
    press,
    props: {
      ...press.props,
      onPointerDown: event => { at.current = { x: event.clientX, y: event.clientY }; press.props.onPointerDown(event); },
      onContextMenu: event => { at.current = { x: event.clientX, y: event.clientY }; press.props.onContextMenu(event); },
    },
  };
}

function BarItem({ ui, taskRef, link, hidden }) {
  const { press, props } = useLinkMenu(ui, taskRef, link);
  const open = anchorProps(ui, taskRef, link);
  return (
    <ButtonBase
      {...open} {...props} data-link-item={link.id} data-hidden={hidden || undefined} className="h5-tasklink-item" translate="no" title={`${link.name}\n${link.url}`}
      onClick={event => { if (press.clicked()) { event.preventDefault(); return; } open.onClick(event); }}
      sx={theme => ({
        flex: '0 0 auto', display: 'inline-flex', alignItems: 'center', gap: 0.5, height: theme.taskLinks.item, maxWidth: theme.taskLinks.maxWidth, px: 0.75, borderRadius: '4px',
        color: 'text.secondary', textDecoration: 'none', fontSize: theme.taskLinks.fontSize, lineHeight: 1.5, userSelect: 'none', WebkitTouchCallout: 'none',
        '@media (hover: hover)': { '&:hover': { bgcolor: 'action.hover', color: 'text.primary' } },
        '&.Mui-focusVisible': { outline: `2px solid ${theme.palette.primary.main}`, outlineOffset: -2 },
        [TOUCH]: { height: theme.taskLinks.barTouch, minWidth: theme.taskLinks.barTouch },
        ...(hidden ? { position: 'absolute', visibility: 'hidden', pointerEvents: 'none' } : null),
      })}
    >
      <LinkGlyph own={link.own} />
      <Box component="span" sx={{ minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{link.name}</Box>
    </ButtonBase>
  );
}

const BAR = state => ({ links: state.wide ? state.taskLinks : null });

// The computer's link bar under the session header: the links in the person's order; what does not fit is behind the "+N" pill (the Links menu).
export function TaskLinkBar({ ui }) {
  const state = useStore(ui, BAR, shallowEqual);
  const info = state.links;
  if (!info || !info.links.length) return null;
  return <LinkBarRow ui={ui} info={info} />;
}

function LinkBarRow({ ui, info }) {
  const theme = useTheme();
  const room = useRef(null);
  const pill = useRef(null);
  const [count, setCount] = useState(info.links.length);
  const measure = useCallback(() => {
    const node = room.current;
    if (!node || !pill.current) return;
    const widths = [...node.querySelectorAll('[data-link-item]')].map(item => item.getBoundingClientRect().width);
    setCount(fitCount(widths, node.clientWidth, { gap: theme.taskLinks.gap, pill: pill.current.getBoundingClientRect().width }));
  }, [theme]);
  useLayoutEffect(measure);
  useLayoutEffect(() => {
    if (typeof ResizeObserver !== 'function' || !room.current) return undefined;
    const observer = new ResizeObserver(measure);
    observer.observe(room.current);
    return () => observer.disconnect();
  }, [measure]);
  const more = info.links.length - count;
  const Pill = (
    <ButtonBase
      ref={pill} id="h5-tasklink-more" aria-haspopup="menu" aria-label={t('Links')} title={t('Links')}
      onClick={event => ui.actions.openLinksList(event.currentTarget)}
      sx={theme => ({
        flex: '0 0 auto', display: 'inline-flex', alignItems: 'center', gap: 0.5, height: theme.taskLinks.item, px: 1, borderRadius: theme.taskLinks.item / 2 + 'px', border: 1, borderColor: 'divider',
        color: 'text.secondary', fontSize: theme.taskLinks.fontSize, lineHeight: 1,
        '@media (hover: hover)': { '&:hover': { bgcolor: 'action.hover', color: 'text.primary' } },
        [TOUCH]: { height: theme.taskLinks.barTouch, minWidth: theme.taskLinks.barTouch },
        ...(more > 0 ? null : { position: 'absolute', visibility: 'hidden', pointerEvents: 'none' }),
      })}
    >
      <LinkGlyph />
      <span>{`+${Math.max(more, 1)}`}</span>
    </ButtonBase>
  );
  return (
    <Box
      id="h5-tasklink-bar" component="nav" aria-label={t('Links')}
      sx={theme => ({
        flex: '0 0 auto', boxSizing: 'border-box', display: 'flex', alignItems: 'center', gap: theme.taskLinks.gap + 'px', height: theme.taskLinks.bar, px: 1, bgcolor: 'background.paper', backgroundImage: overlay(1),
        borderBottom: 1, borderColor: 'divider', overflow: 'hidden', position: 'relative', zIndex: 2, [TOUCH]: { height: theme.taskLinks.barTouch },
      })}
    >
      <Box ref={room} sx={{ flex: '1 1 auto', minWidth: 0, height: '100%', display: 'flex', alignItems: 'center', gap: theme.taskLinks.gap + 'px', overflow: 'hidden', position: 'relative' }}>
        {info.links.map((link, index) => <BarItem key={link.id} ui={ui} taskRef={info.ref} link={link} hidden={index >= count} />)}
        {Pill}
      </Box>
      <IconButton
        id="h5-tasklink-edit" {...named(t('Edit links…'))} onClick={() => ui.actions.openTaskLinks(info.ref, { focus: 'first' })}
        sx={{ color: 'text.secondary', p: 0, width: 24, height: 24, [TOUCH]: { width: 44, height: 44 } }}
      >
        <Icon name="edit" size={14} />
      </IconButton>
    </Box>
  );
}

// The phone's Links button in the session header: a link icon with the number of links.
export function HeaderLinksButton({ ui, info }) {
  if (!info || !info.links.length) return null;
  return (
    <ButtonBase
      id="h5-header-links" aria-label={t('Links')} title={t('Links')} aria-haspopup="dialog" onClick={event => ui.actions.openLinksList(event.currentTarget)}
      sx={theme => ({ flex: '0 0 auto', display: 'inline-flex', alignItems: 'center', justifyContent: 'center', gap: 0.5, height: 44, minWidth: 44, px: 0.5, borderRadius: '22px', color: 'text.secondary', typography: 'caption',
        '&.Mui-focusVisible': { outline: `2px solid ${theme.palette.primary.main}`, outlineOffset: -2 } })}
    >
      <Icon name="link" size={22} />
      <span className="h5-tasklink-count">{info.links.length}</span>
    </ButtonBase>
  );
}

const POPUPS = state => ({ links: state.taskLinks, popup: state.linksPopup, menu: state.linkMenu });

// The computer's Links menu and the menu of one link (Open, Copy link, Edit…, Remove), over the page.
export function TaskLinkPopups({ ui }) {
  const { links: info, popup, menu } = useStore(ui, POPUPS, shallowEqual);
  const theme = useTheme();
  const shown = info && popup && popup.kind === 'menu' && popup.ref === info.ref && info.links.length ? popup : null;
  const link = menu && info && menu.ref === info.ref ? info.links.find(item => item.id === menu.id) : null;
  const close = () => ui.set({ linksPopup: null });
  const closeLink = () => ui.set({ linkMenu: null });
  const act = run => { closeLink(); run(); };
  const row = { [TOUCH]: { minHeight: 44 } };
  return (
    <>
      <Menu
        id="h5-tasklinks-menu" anchorEl={shown ? shown.anchor : null} open={Boolean(shown)} onClose={close}
        anchorOrigin={{ vertical: 'bottom', horizontal: 'right' }} transformOrigin={{ vertical: 'top', horizontal: 'right' }}
        slotProps={{ paper: { sx: { width: theme.taskLinks.menu, maxWidth: 'calc(100vw - 16px)' } }, list: { 'aria-label': t('Links') } }}
      >
        {shown ? info.links.map(item => <LinksMenuRow key={item.id} ui={ui} taskRef={info.ref} link={item} close={close} />) : null}
        <Divider key="line" />
        <MenuItem id="h5-tasklinks-add" onClick={() => { close(); ui.actions.openTaskLinks(info.ref, { focus: 'paste' }); }} sx={row}>
          <ListItemIcon><Icon name="add" size={20} /></ListItemIcon>
          <ListItemText>{t('Add links…')}</ListItemText>
        </MenuItem>
        <MenuItem id="h5-tasklinks-edit" onClick={() => { close(); ui.actions.openTaskLinks(info.ref, { focus: 'first' }); }} sx={row}>
          <ListItemIcon><Icon name="edit" size={20} /></ListItemIcon>
          <ListItemText>{t('Edit links…')}</ListItemText>
        </MenuItem>
      </Menu>
      <Menu
        id="h5-tasklink-menu" open={Boolean(link)} onClose={closeLink} anchorReference="anchorPosition" anchorPosition={menu ? { top: menu.top, left: menu.left } : undefined}
        slotProps={{ list: { 'aria-label': link ? `${link.name}: ${t('Actions')}` : t('Actions') } }}
      >
        {link ? [
          <MenuItem key="open" data-item="open" data-track="h5-tasklink-menu-open" onClick={() => act(() => ui.actions.openTaskLink(info.ref, link.url))} sx={row}>{t('Open')}</MenuItem>,
          <MenuItem key="copy" data-item="copy" data-track="h5-tasklink-menu-copy" onClick={() => act(() => void copyText(link.url).then(ok => ui.notify(ok ? 'Link copied' : 'Could not copy', ok ? 'success' : 'error')))} sx={row}>{t('Copy link')}</MenuItem>,
          <MenuItem key="edit" data-item="edit" data-track="h5-tasklink-menu-edit" onClick={() => act(() => { close(); ui.set({ linksPopup: null }); ui.actions.openTaskLinks(info.ref, { focus: link.id }); })} sx={row}>{t('Edit…')}</MenuItem>,
          <MenuItem key="remove" data-item="remove" data-track="h5-tasklink-menu-remove" onClick={() => act(() => void ui.actions.removeTaskLink(info.ref, link.id))} sx={row}>{t('Remove')}</MenuItem>,
        ] : null}
      </Menu>
    </>
  );
}

function LinksMenuRow({ ui, taskRef, link, close }) {
  const { press, props } = useLinkMenu(ui, taskRef, link);
  const open = anchorProps(ui, taskRef, link);
  return (
    <MenuItem
      {...open} {...props} className="h5-tasklinks-row" data-link-row={link.id} title={`${keep(link.name)}\n${link.url}`}
      onClick={event => { if (press.clicked()) { event.preventDefault(); return; } open.onClick(event); close(); }}
      sx={{ gap: 0, [TOUCH]: { minHeight: 44 } }}
    >
      <ListItemIcon sx={{ color: 'text.secondary' }}><LinkGlyph own={link.own} size={16} /></ListItemIcon>
      <ListItemText translate="no" slotProps={{ primary: { noWrap: true } }} sx={{ flex: '1 1 auto', minWidth: 0 }}>{link.name}</ListItemText>
      <Box component="span" translate="no" sx={{ flex: '0 1 auto', minWidth: 0, maxWidth: '50%', pl: 1, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', color: 'text.disabled', typography: 'caption' }}>{hostOf(link.url)}</Box>
    </MenuItem>
  );
}
