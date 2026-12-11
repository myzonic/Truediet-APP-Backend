import { readFileSync } from 'fs';

const content = readFileSync('F:/True Diet APP DEVELOPMENT/server/src/lib/push.ts', 'utf8');
console.log('=== Push Infrastructure Analysis ===');
console.log('');

// Check for FCM/APNs configuration
const fcmMatch = content.match(/FCM|fcm|android|google|service.account/gi);
console.log('FCM references:', fcmMatch ? fcmMatch.length : 0);

const apnsMatch = content.match(/APNs|apns|apple|apns_key|apple_team_id|bundle_id/gi);
console.log('APNs references:', apnsMatch ? apnsMatch.length : 0);

console.log('');

// Check for webinar reminders
const webinarMatch = content.match(/webinar-reminder|sendWebinarReminders/gi);
console.log('Webinar reminder references:', webinarMatch ? webinarMatch.length : 0);

console.log('');

// Check for deduction key pattern
const dedupeMatch = content.match(/dedupeKey.*webinar/gi);
console.log('Webinar dedupe key references:', dedupeMatch ? dedupeMatch.length : 0);

console.log('');

// Check for retry logic
const retryMatches = content.match(/retry|Retry|MAX_RETRIES/gi);
console.log('Retry references:', retryMatches ? retryMatches.length : 0);