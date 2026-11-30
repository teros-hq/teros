// Preload for the UTT-AC-1 run: the old board collections are unreadable from backend code.
import { installOldCollectionsGuard } from './old-collections-guard';

installOldCollectionsGuard();
