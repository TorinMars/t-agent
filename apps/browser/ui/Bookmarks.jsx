import { useCallback, useEffect, useRef, useState } from 'react';
import Box from '@mui/material/Box';
import Button from '@mui/material/Button';
import Dialog from '@mui/material/Dialog';
import DialogActions from '@mui/material/DialogActions';
import DialogContent from '@mui/material/DialogContent';
import DialogTitle from '@mui/material/DialogTitle';
import IconButton from '@mui/material/IconButton';
import List from '@mui/material/List';
import ListItem from '@mui/material/ListItem';
import ListItemButton from '@mui/material/ListItemButton';
import MenuItem from '@mui/material/MenuItem';
import Paper from '@mui/material/Paper';
import Snackbar from '@mui/material/Snackbar';
import TextField from '@mui/material/TextField';
import Typography from '@mui/material/Typography';
import { Icon } from '../../../scripts/h5-shell/Icons.jsx';
import { PageShell, Empty, Letter } from './PageShell.jsx';
import { findNode, folderList, hostOfUrl, letterOf, pathTo } from './internal-model.mjs';

// The folder the address asks for: tagent-browser://bookmarks/?folder=<id> (the bookmarks bar's folders open here).
export function folderFromSearch(search) {
  const value = new URLSearchParams(search || '').get('folder');
  return value || 'bar';
}

// Add or edit one record. `edit` is the record, or { kind, parentId } for a new one.
function EditDialog({ edit, tree, onClose, onSave }) {
  const isNew = !edit.id;
  const folder = edit.kind === 'folder';
  const [title, setTitle] = useState(edit.title || '');
  const [url, setUrl] = useState(edit.url || '');
  const [parentId, setParentId] = useState(edit.parentId || 'bar');
  const folders = folderList(tree, folder ? edit.id : null);
  const heading = isNew ? (folder ? 'New folder' : 'New bookmark') : (folder ? 'Rename folder' : 'Edit bookmark');
  const submit = event => { event.preventDefault(); onSave({ title, url, parentId }); };
  return (
    <Dialog open onClose={onClose} fullWidth maxWidth="xs" slotProps={{ paper: { component: 'form', onSubmit: submit } }}>
      <DialogTitle>{heading}</DialogTitle>
      <DialogContent sx={{ display: 'flex', flexDirection: 'column', gap: 2, pt: '8px !important' }}>
        <TextField id="editTitle" label="Name" value={title} onChange={event => setTitle(event.target.value)} autoFocus fullWidth size="small" />
        {!folder && <TextField id="editUrl" label="Address" value={url} onChange={event => setUrl(event.target.value)} fullWidth size="small" error={Boolean(url) && !/^(https?|tagent-browser):\/\//i.test(url.trim())} />}
        <TextField id="editFolder" select label="Folder" value={parentId} onChange={event => setParentId(event.target.value)} fullWidth size="small">
          {folders.map(item => <MenuItem key={item.id} value={item.id} sx={{ pl: 2 + item.depth * 2 }}>{item.title}</MenuItem>)}
        </TextField>
      </DialogContent>
      <DialogActions>
        <Button onClick={onClose}>Cancel</Button>
        <Button id="saveEdit" type="submit" variant="contained" disableElevation disabled={!folder && !/^(https?|tagent-browser):\/\//i.test(url.trim())}>Save</Button>
      </DialogActions>
    </Dialog>
  );
}

// tagent-browser://bookmarks: the bookmark manager. The two top folders and their folders on the left, the folder's content on the right, search over
// every bookmark, add / edit / move / delete (a deletion runs at once and offers Undo).
export function Bookmarks({ api, search }) {
  const [tree, setTree] = useState([]);
  const [folderId, setFolderId] = useState(folderFromSearch(search));
  const [text, setText] = useState('');
  const [found, setFound] = useState([]);
  const [edit, setEdit] = useState(null);
  const [undo, setUndo] = useState(null); // { ids, name }
  // A menu of the bookmarks bar opens this page with `edit=<id>` or `add=bookmark|folder` (main/bookmark-menus.js): the dialog opens once.
  const asked = useRef(new URLSearchParams(search || ''));
  useEffect(() => {
    if (!tree.length || !asked.current) return;
    const query = asked.current;
    asked.current = null;
    const record = query.get('edit') && findNode(tree, query.get('edit'));
    if (record) setEdit(record);
    else if (query.get('add') === 'folder') setEdit({ kind: 'folder', parentId: folderFromSearch(search) });
    else if (query.get('add') === 'bookmark') setEdit({ kind: 'bookmark', parentId: folderFromSearch(search), title: query.get('title') || '', url: query.get('url') || '' });
  }, [tree, search]);
  const load = useCallback(() => api.bookmarks.tree().then(setTree).catch(() => setTree([])), [api]);
  useEffect(() => { load(); return api.data.on('bookmarks', load); }, [api, load]);
  useEffect(() => {
    if (!text.trim()) { setFound([]); return undefined; }
    const timer = setTimeout(() => api.bookmarks.search(text).then(setFound).catch(() => setFound([])), 100);
    return () => clearTimeout(timer);
  }, [api, text, tree]);

  const folder = findNode(tree, folderId) || findNode(tree, 'bar');
  const searching = Boolean(text.trim());
  const items = searching ? found : (folder ? folder.children : []);
  const trail = folder ? pathTo(tree, folder.id) : null;

  const save = values => {
    const done = () => { setEdit(null); load(); };
    if (edit.id) {
      const update = { title: values.title, ...(edit.kind === 'folder' ? {} : { url: values.url }) };
      api.bookmarks.update(edit.id, update).then(() => (values.parentId !== edit.parentId ? api.bookmarks.move(edit.id, { parentId: values.parentId }) : null)).then(done);
    } else if (edit.kind === 'folder') api.bookmarks.addFolder({ title: values.title, parentId: values.parentId }).then(done);
    else api.bookmarks.add({ title: values.title, url: values.url, parentId: values.parentId }).then(done);
  };
  const remove = item => api.bookmarks.remove(item.id).then(ids => { setUndo({ ids, name: item.title }); load(); });
  const restore = () => { const ids = undo.ids; setUndo(null); api.bookmarks.restore(ids).then(load); };

  const sidebar = nodes => nodes.filter(node => node.kind === 'folder').map(node => (
    <Box key={node.id}>
      <ListItemButton className="folder" data-id={node.id} selected={!searching && folder && node.id === folder.id} onClick={() => { setFolderId(node.id); setText(''); }} sx={{ borderRadius: '4px', gap: 1.5, py: 0.5, minHeight: 40 }}>
        <Icon name={!searching && folder && node.id === folder.id ? 'folderOpen' : 'folder'} size={20} />
        <Typography variant="body2" noWrap>{node.title}</Typography>
      </ListItemButton>
      {node.children.some(child => child.kind === 'folder') && <Box sx={{ pl: 2 }}>{sidebar(node.children)}</Box>}
    </Box>
  ));

  return (
    <PageShell
      wide
      title="Bookmarks"
      icon="star"
      search={{ value: text, placeholder: 'Search bookmarks', onChange: setText }}
      actions={(
        <>
          <Button id="importChrome" color="inherit" href="tagent-browser://import/">Import from Chrome</Button>
          <Button id="addFolder" color="inherit" onClick={() => setEdit({ kind: 'folder', parentId: folder ? folder.id : 'bar' })}>New folder</Button>
          <Button id="addBookmark" color="inherit" onClick={() => setEdit({ kind: 'bookmark', parentId: folder ? folder.id : 'bar' })}>New bookmark</Button>
        </>
      )}
    >
      <Box sx={{ display: 'flex', gap: 3, alignItems: 'flex-start' }}>
        <Box component="nav" aria-label="Folders" sx={{ width: 240, flex: 'none', position: 'sticky', top: 80 }}>{sidebar(tree)}</Box>
        <Box sx={{ flex: 1, minWidth: 0 }}>
          <Typography className="trail" variant="subtitle2" color="text.secondary" sx={{ mb: 1 }}>{searching ? `Results for "${text.trim()}"` : (trail || []).join(' / ')}</Typography>
          {items.length === 0
            ? <Empty>{searching ? 'No matching bookmarks' : 'This folder is empty'}</Empty>
            : (
              <Paper variant="outlined">
                <List disablePadding>
                  {items.map(item => (
                    <ListItem key={item.id} className={item.kind === 'folder' ? 'item folderItem' : 'item bookmark'} data-id={item.id} divider sx={{ gap: 2, py: 0.5, minHeight: 56 }}>
                      {item.kind === 'folder'
                        ? (
                          <>
                            <Box sx={{ display: 'flex', color: 'text.secondary', width: 32, justifyContent: 'center' }}><Icon name="folder" size={24} /></Box>
                            <ListItemButton className="open" onClick={() => { setFolderId(item.id); setText(''); }} sx={{ flex: 1, minWidth: 0, py: 1 }}><Typography className="title" variant="body1" noWrap>{item.title}</Typography></ListItemButton>
                          </>
                        )
                        : (
                          <>
                            <Letter text={letterOf(item.title, item.url)} />
                            <Box component="a" className="link" href={item.url} title={item.url} sx={{ flex: 1, minWidth: 0, display: 'block', py: 0.5 }}>
                              <Typography className="title" variant="body1" noWrap>{item.title || item.url}</Typography>
                              <Typography className="host" variant="caption" color="text.secondary" noWrap component="div">{hostOfUrl(item.url)}</Typography>
                            </Box>
                          </>
                        )}
                      <IconButton className="edit" aria-label="Edit" title="Edit" onClick={() => setEdit(item)} sx={{ width: 40, height: 40 }}><Icon name="edit" size={18} /></IconButton>
                      <IconButton className="delete" aria-label="Delete" title="Delete" onClick={() => remove(item)} sx={{ width: 40, height: 40 }}><Icon name="delete" size={18} /></IconButton>
                    </ListItem>
                  ))}
                </List>
              </Paper>
            )}
        </Box>
      </Box>
      {edit && <EditDialog key={edit.id || `${edit.kind}-new`} edit={edit} tree={tree} onClose={() => setEdit(null)} onSave={save} />}
      <Snackbar
        open={Boolean(undo)}
        autoHideDuration={8000}
        onClose={(_event, reason) => { if (reason !== 'clickaway') setUndo(null); }}
        message={undo ? `Deleted "${undo.name}"` : ''}
        action={<Button id="undoDelete" color="primary" size="small" onClick={restore}>Undo</Button>}
      />
    </PageShell>
  );
}
