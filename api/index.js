import { createApp } from '../src/api/api.js';
import { upsertSite } from '../src/db.js';

upsertSite({ id: 'county',  name: 'Arapahoe County',      baseUrl: 'https://www.arapahoegov.com' });
upsertSite({ id: 'library', name: 'Arapahoe Library',     baseUrl: 'https://arapahoelibraries.org' });
upsertSite({ id: 'parks',   name: 'Arapahoe Parks & Rec', baseUrl: 'https://www.arapahoegov.com/parks' });

const app = createApp();
export default app;
