import { SessionUndoProvider } from '@/components/ui/motion-primitives';
import type { LmaClient } from '@/services/api';
import { AppLayout, type AppLayoutProps } from './AppLayout';
import { AssistantProvider } from './providers/AssistantProvider';

export default function Workspace({ client, ...layout }: AppLayoutProps & { client: LmaClient }) {
  return (
    <AssistantProvider client={client}>
      <SessionUndoProvider>
        <AppLayout {...layout} />
      </SessionUndoProvider>
    </AssistantProvider>
  );
}
