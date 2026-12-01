/**
 * cleanup-stale-storage-attachments.mjs
 * 
 * Removes task attachment documents from Firestore where the URL
 * points to firebasestorage.googleapis.com (old Firebase Storage approach).
 * Safe to re-run; only deletes attachments with source !== 'google_drive'.
 * 
 * Usage:
 *   node scripts/cleanup-stale-storage-attachments.mjs
 */

import { initializeApp, cert } from 'firebase-admin/app';
import { getFirestore } from 'firebase-admin/firestore';
import { readFileSync } from 'fs';
import { join, dirname } from 'path';
import { fileURLToPath } from 'url';

const __dirname = dirname(fileURLToPath(import.meta.url));

// --- CONFIG ---
// Set GOOGLE_APPLICATION_CREDENTIALS env var, or place serviceAccountKey.json next to this script
const PROJECT_ID = 'project-palnner';

initializeApp({ projectId: PROJECT_ID });
const db = getFirestore();

async function cleanupStaleAttachments() {
  console.log('🔍 Scanning for stale Firebase Storage attachments...\n');

  // Scan all tasks/{taskId}/attachments subcollections
  const tasksSnap = await db.collection('tasks').get();
  let totalDeleted = 0;
  let totalScanned = 0;

  for (const taskDoc of tasksSnap.docs) {
    const attSnap = await taskDoc.ref.collection('attachments').get();
    for (const attDoc of attSnap.docs) {
      totalScanned++;
      const data = attDoc.data();
      const isStaleStorage =
        data.source === 'firebase_storage' ||
        (data.downloadURL && data.downloadURL.includes('firebasestorage.googleapis.com') && data.source !== 'google_drive') ||
        (!data.source && data.downloadURL && data.downloadURL.includes('firebasestorage.googleapis.com'));

      if (isStaleStorage) {
        console.log(`  🗑️  Deleting stale attachment [${attDoc.id}] from task [${taskDoc.id}]`);
        console.log(`       URL: ${data.downloadURL || data.url || '(none)'}`);
        await attDoc.ref.delete();
        totalDeleted++;
      }
    }
  }

  // Also scan projects/{projectId}/tasks/{taskId}/attachments
  const projectsSnap = await db.collection('projects').get();
  for (const projectDoc of projectsSnap.docs) {
    const tasksInProject = await projectDoc.ref.collection('tasks').get();
    for (const taskDoc of tasksInProject.docs) {
      const attSnap = await taskDoc.ref.collection('attachments').get();
      for (const attDoc of attSnap.docs) {
        totalScanned++;
        const data = attDoc.data();
        const isStaleStorage =
          data.source === 'firebase_storage' ||
          (data.downloadURL && data.downloadURL.includes('firebasestorage.googleapis.com') && data.source !== 'google_drive') ||
          (!data.source && data.downloadURL && data.downloadURL.includes('firebasestorage.googleapis.com'));

        if (isStaleStorage) {
          console.log(`  🗑️  Deleting stale attachment [${attDoc.id}] from project/task [${projectDoc.id}/${taskDoc.id}]`);
          console.log(`       URL: ${data.downloadURL || data.url || '(none)'}`);
          await attDoc.ref.delete();
          totalDeleted++;
        }
      }
    }
  }

  console.log(`\n✅ Done. Scanned: ${totalScanned} attachments. Deleted: ${totalDeleted} stale Firebase Storage records.`);
}

cleanupStaleAttachments().catch(console.error);
