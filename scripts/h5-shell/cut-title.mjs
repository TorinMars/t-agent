// The tooltip of a one-line row of the two dense popups (the saved commands list and the search and command bar): the full text, only while a part of the row is cut with an
// ellipsis. Spread on the row; it is read when the pointer or the keyboard reaches it, so no layout is measured before that.
export function cutTitleProps(text) {
  const update = event => {
    const row = event.currentTarget;
    const cut = [row, ...row.querySelectorAll('*')].some(node => node.scrollWidth > node.clientWidth && getComputedStyle(node).textOverflow === 'ellipsis');
    if (cut) row.title = text;
    else row.removeAttribute('title');
  };
  return { onMouseEnter: update, onFocus: update };
}
