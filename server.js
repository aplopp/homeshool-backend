const express = require('express');
const axios = require('axios');
const cors = require('cors');
const { createArticleLinkService } = require('./article-links');
const { createCachedLoader } = require('./cached-loader');
const { createCatholicCultureService } = require('./catholic-culture');

// Date-specific calendar data changes rarely.
const DAY_CACHE_TTL_SECONDS = 24 * 60 * 60;
const loadCached = createCachedLoader({ maxEntries: 512 });

require('dotenv').config();

const articleLinks = createArticleLinkService();

const app = express();
const allowedOrigins = [
  'http://localhost:5173',
  'http://127.0.0.1:5173',
  'http://[::1]:5173',
  'https://homeshool.onrender.com',
];
app.use(
  cors({
    origin: function (origin, callback) {
      // Check if the request's origin is in the allowedOrigins array
      if (allowedOrigins.indexOf(origin) !== -1 || !origin) {
        callback(null, true);
      } else {
        callback(new Error('Not allowed by CORS'));
      }
    },
  }),
);

const getLiturgicalDayInformation = (datestring) =>
  loadCached(`celebrations-${datestring}`, DAY_CACHE_TTL_SECONDS, async () => {
    const matches = datestring.match(/(\d{2})-(\d{2})-(\d{4})/);
    const urlDatestring = `${matches[3]}/${matches[1]}/${matches[2]}`;
    const apiUrl = `http://calapi.inadiutorium.cz/api/v0/en/calendars/general-en/${urlDatestring}`;
    const response = await axios.get(apiUrl, { timeout: 15000 });
    if (!response.data || !Array.isArray(response.data.celebrations)) {
      throw new Error('Invalid liturgical calendar response');
    }
    return response.data;
  });
const PORT = process.env.PORT || 3000;
const loadArticleLinks = async (datestring) => {
  const day = await getLiturgicalDayInformation(datestring);
  return articleLinks.getLinks(datestring, day.celebrations);
};

app.get(
  '/liturgical-calendar/:datestring([0-9]{2}-[0-9]{2}-[0-9]{4})/links',
  async (req, res) => {
    try {
      res.json(await loadArticleLinks(req.params.datestring));
    } catch (error) {
      console.error('Error fetching liturgical article links');
      res
        .status(502)
        .json({ error: 'Failed to load liturgical article links' });
    }
  },
);

// Keep the JSON-string response for older frontends during deployment.
// This route no longer calls OpenAI or requires an API key.
app.get(
  '/liturgical-calendar/:datestring([0-9]{2}-[0-9]{2}-[0-9]{4})/description',
  async (req, res) => {
    try {
      const result = await loadArticleLinks(req.params.datestring);
      const markdown = result.celebrations
        .map(({ title, links }) => {
          const list = links
            .map((link) => `- [Read at ${link.source}](${link.url})`)
            .join('\n');
          return `## ${title}\n\n${list || 'No verified article links found.'}`;
        })
        .join('\n\n');
      res.json(
        (markdown || 'No celebrations for this date.') +
          (result.partial
            ? '\n\nSome sources could not be checked. Please try again.'
            : ''),
      );
    } catch (error) {
      console.error('Error fetching liturgical article links');
      res
        .status(502)
        .json({ error: 'Failed to load liturgical article links' });
    }
  },
);
// Catholic Culture is the exclusive source for the current frontend.
const loadCatholicDay = createCatholicCultureService({
  fetchPage: async (url) => {
    const response = await axios.get(url, {
      timeout: 15000,
      maxContentLength: 2 * 1024 * 1024,
      maxRedirects: 3,
      beforeRedirect: (options) => {
        if (options.protocol !== 'https:' || options.hostname !== 'www.catholicculture.org' ||
            (options.port && options.port !== '443') || options.auth) {
          throw new Error('Unsupported Catholic Culture redirect');
        }
      },
      responseType: 'text',
    });
    return response.data;
  },
});
app.get(
  '/liturgical-calendar/:datestring([0-9]{2}-[0-9]{2}-[0-9]{4})/content',
  async (req, res) => {
    try {
      res.json(await loadCached(
        `catholic-culture-v2-${req.params.datestring}`,
        DAY_CACHE_TTL_SECONDS,
        () => loadCatholicDay(req.params.datestring),
      ));
    } catch {
      console.error('Error fetching Catholic Culture day');
      res.status(502).json({ error: 'Failed to load Catholic Culture day' });
    }
  },
);

// Proxy endpoint
app.get(
  '/liturgical-calendar/:datestring([0-9]{2}-[0-9]{2}-[0-9]{4})/',
  async (req, res) => {
    const datestring = req.params.datestring;
    try {
      const info = await getLiturgicalDayInformation(datestring);
      // Forward the response back to the client
      res.json(info);
    } catch (error) {
      console.error('Error while proxying:', error);
      res.status(500).send('Error proxying request.');
    }
  },
);

// Start the server
app.listen(PORT, () => {
  console.log(`Server is running on port ${PORT}`);
});
