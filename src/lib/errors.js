'use strict';
class AppError extends Error {
  constructor(message, status = 400, code = 'error') {
    super(message);
    this.status = status;
    this.code = code;
    this.expose = true;
  }
}
const forbidden = (msg = 'No tenés permiso para realizar esta acción.') => new AppError(msg, 403, 'forbidden');
const notFound = (msg = 'No encontramos lo que buscás.') => new AppError(msg, 404, 'not_found');
const badRequest = (msg) => new AppError(msg, 400, 'bad_request');
const conflict = (msg) => new AppError(msg, 409, 'conflict');
module.exports = { AppError, forbidden, notFound, badRequest, conflict };
