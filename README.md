# Homeshool backend

Run `npm install`, then `node server.js` (default port 3000). No OpenAI key is
needed. This service uses Node 18.17 or newer for the HTML parser dependency.

## Catholic Culture day content

`GET /liturgical-calendar/MM-dd-yyyy/content` returns
`{ sourceUrl, heading, title, content, linkedSaints }`. Content is a restricted
document tree, extracted from the day headings and article siblings following
`.content > .relatedcontent`. Scripts, event handlers and publisher styles are
not returned.

When an article says a memorial is superseded, the service follows up to three
explicit saint links to Catholic Culture calendar pages, identified by `id` or
`date`. Those pages are returned in `linkedSaints` with their own source URLs.
It does not guess a prior year or recursively crawl biography links. The
frontend selects biography paragraphs and omits seasonal and supplementary text.

Requests have a 15-second timeout, a 2 MB response limit and at most three HTTPS
redirects within www.catholicculture.org. Linked pages load concurrently after
the main page. Successful complete results are cached for 24 hours; failures
return HTTP 502 and remain retryable. No Firebase records are changed.

Deploy/restart this backend before the frontend that requires `linkedSaints`.
The frontend's versioned local cache discards responses from the older schema.
The following legacy routes remain for older frontends.

## Liturgical calendar and article links

- `GET /liturgical-calendar/MM-dd-yyyy/` returns the calendar provider's JSON.
  Successful calendar data is cached for 24 hours (up to 512 entries). Provider
  errors return HTTP 500. Calendar requests time out after 15 seconds.
- `GET /liturgical-calendar/MM-dd-yyyy/links` returns
  `{ celebrations: [{ title, links: [{ source, url }] }], partial }`.
  Each celebration's links are ordered Vatican News, My Catholic Life!, then
  Franciscan Media. No scraped article text is returned.
- Links are discovered from Vatican's dated saint pages and public feast indexes,
  My Catholic Life!'s year-wide index, and Franciscan Media's public WordPress
  search. Each candidate is fetched and checked for a matching title, article
  content, allowed publisher, and article URL. Calendar-only entries, 404/410s,
  unrelated articles and unsupported URLs are omitted. Matching is deliberately
  conservative: name variations beyond recognized normalization may be omitted.
- A failed source does not hide other verified links. `partial: true` means at
  least one source check failed; retry incomplete lookups rather than treating
  them as confirmed absences. Failures log the source name without HTML bodies
  or HTTP client configurations. Challenge/login pages are not cached.
- Source pages and complete link results (including empty matches) are cached
  for 24 hours, sharing pending work, up to 128 entries. Partial aggregate results
  are not cached. Each article request has an 8-second timeout, a 2 MB response
  limit, and up to three same-publisher HTTPS redirects. Franciscan Media
  requests are spaced at least 10 seconds apart to respect its crawl delay, so
  cold lookups, especially dates with multiple celebrations, can take tens of
  seconds. Repeat lookups use the cache. A link is verified at lookup time; it
  can change before the next refresh.
- The legacy `/description` route still returns a JSON string containing
  Markdown links so older frontends keep working during deployment. It no
  longer generates descriptions or contacts OpenAI.

Caches are per process and clear on restart, redeployment or host sleep that
restarts the process. There are no database migrations or Firebase writes.
Deploy this backend and install its updated dependencies before deploying the
frontend that calls `/links`. Rolling back the UI alone keeps working through
`/description`; rolling back the backend first removes `/links`.

## Verification

Run `npm test`. Isolated tests cover cache reuse, expiry, concurrent work,
failed-load retry, bounds, source priority, missing/mismatched articles, malformed
responses, partial-source failures, safe URLs and feast discovery. They make no
network requests. Live smoke checks are separate; publisher markup, access rules,
and name coverage can change and should be checked when source lookup failures
appear in logs.
