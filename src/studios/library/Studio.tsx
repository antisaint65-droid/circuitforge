import { useEffect } from 'react';
import type { StudioProps } from '@/shared/studio/contract';
import { Browse } from './Browse';
import { Categories, Shapes } from './Collections';
import { Compare } from './Compare';
import { Detail } from './Detail';
import { Editor } from './Editor';
import { Import } from './Import';

export default function Studio(props: StudioProps) {
  const { api, item = '' } = props;
  const library = api.libraryEditor;
  useEffect(() => {
    // Another tab may have added parts since this one last looked.
    if (library?.store.getState().status === 'ready') void library.refresh();
    else void library?.start();
  }, [library]);
  if (!library) return null;
  const [, place, id] = /^(part|edit)-(.+)$/.exec(item) ?? [];
  const page =
    place === 'part' ? <Detail key={id} id={id!} {...props} library={library} />
    : place === 'edit' ? <Editor key={id} id={id!} {...props} library={library} />
    : item === 'import' ? <Import library={library} />
    : item === 'compare' ? <Compare library={library} />
    : item === 'shapes' ? <Shapes library={library} />
    : item === 'categories' ? <Categories library={library} />
    : <Browse {...props} library={library} />;
  return <div className="mx-auto max-w-3xl px-4 py-5">{page}</div>;
}
