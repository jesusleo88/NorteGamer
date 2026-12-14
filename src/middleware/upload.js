'use strict';
const multer = require('multer');
const config = require('../config');
const { csrfAfterUpload } = require('./csrf');
const { badRequest } = require('../lib/errors');

const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: config.storage.maxUploadBytes, files: 12, fields: 300 },
});

/** multer + verificación CSRF posterior (el cuerpo multipart recién está disponible después de multer). */
function uploadFiles(field = 'files', max = 10) {
  const mw = upload.array(field, max);
  return [
    (req, res, next) => mw(req, res, (err) => {
      if (!err) return next();
      if (err.code === 'LIMIT_FILE_SIZE') return next(badRequest(`Cada archivo puede pesar hasta ${Math.round(config.storage.maxUploadBytes / 1048576)} MB.`));
      if (err.code === 'LIMIT_FILE_COUNT' || err.code === 'LIMIT_UNEXPECTED_FILE') return next(badRequest(`Podés adjuntar hasta ${max} archivos por vez.`));
      next(err);
    }),
    csrfAfterUpload,
  ];
}
module.exports = { uploadFiles };
