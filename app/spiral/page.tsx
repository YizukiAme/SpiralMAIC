import { MATERIAL_DOCUMENT_UPLOAD_LIMIT } from '@/lib/server/materials/upload-limits';
import { ClassicHomePage } from '../classic-home';

export default function SpiralPage() {
  return <ClassicHomePage maxDocumentBytes={MATERIAL_DOCUMENT_UPLOAD_LIMIT} />;
}
