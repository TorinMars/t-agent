// The icons of the Mail page and its settings part (screen-mail.jsx, MailSettings.jsx). Importing this module adds them to the DRAWN of Icons.jsx, so
// `<Icon name>` draws them like any other. Self-drawn (24 grid, stroke 1.5, round caps and joins, no fill; "UI icons" in docs/design/page-ui-icons.md): the
// library of the page has no envelope, paperclip or open envelope in this style that could be fetched while this was built; swap them in when they are
// added to Icons.jsx. The rest of the page uses library icons already there (search, reload, close, back, archived, image, download).
import { DRAWN } from './Icons.jsx';

Object.assign(DRAWN, {
  // An envelope.
  mail: 'M4 5.5h16a1.5 1.5 0 0 1 1.5 1.5v10a1.5 1.5 0 0 1-1.5 1.5H4A1.5 1.5 0 0 1 2.5 17V7A1.5 1.5 0 0 1 4 5.5z M3 7.5l9 6.5 9-6.5',
  // An envelope with a dot: mark as unread.
  mailUnread: 'M20.5 11v6a1.5 1.5 0 0 1-1.5 1.5H4A1.5 1.5 0 0 1 2.5 17V7A1.5 1.5 0 0 1 4 5.5h9 M3 7.5l9 6.5 3.5-2.5 M19 8.5a2.5 2.5 0 1 0 0-5 2.5 2.5 0 0 0 0 5z',
  // An open envelope: mark as read.
  mailRead: 'M3 10.5l9-6.5 9 6.5V18a1.5 1.5 0 0 1-1.5 1.5h-15A1.5 1.5 0 0 1 3 18z M3 10.5l9 6 9-6',
  // A paperclip: an attachment.
  attachment: 'M20 11.5l-7.8 7.8a4.5 4.5 0 0 1-6.4-6.4l8-8a3 3 0 0 1 4.3 4.3l-8 8a1.5 1.5 0 0 1-2.1-2.1l7.4-7.4',
});
