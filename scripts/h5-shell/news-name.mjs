// The name of a feed as the page shows it: a default feed still carrying its own name may have one in the page's language (ITHome), a name the person
// gave is shown as written.
import { t, keep } from './common.jsx';

export const feedName = (name, builtin) => (builtin ? t(name) : keep(name));
