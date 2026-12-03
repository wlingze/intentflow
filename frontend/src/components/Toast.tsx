import { Toast as SharedToast } from '@intentflow/ui';
import { useApp } from '../state/AppProvider';

export function Toast() {
  const { toast } = useApp();
  if (!toast) return null;
  return <SharedToast kind={toast.kind} message={toast.message} />;
}
