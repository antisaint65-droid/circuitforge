import type { StudioProps } from '@/shared/studio/contract';
import { StudioPlaceholder } from '@/shared/ui/StudioPlaceholder';
import { useSession } from './state';

export default function Studio(props: StudioProps) {
  return <StudioPlaceholder {...props} session={useSession()} />;
}
