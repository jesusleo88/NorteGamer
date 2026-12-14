'use strict';
// Usado por el CLI de knex (npx knex migrate:make ...). La app usa src/db/knexconfig.js
module.exports = require('./src/db/knexconfig')();
