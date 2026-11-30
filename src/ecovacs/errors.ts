/** An error reply from the Ecovacs cloud, with its code */
export class EcovacsError extends Error {
  constructor(
    message: string,
    public readonly code: string,
  ) {
    super(message);
    this.name = new.target.name;
  }
}

/** The account or password is wrong */
export class WrongCredentials extends EcovacsError {}

/** The emailed code is wrong or has expired */
export class CodeRejected extends EcovacsError {}

/** A saved session the cloud no longer accepts - a fresh login is needed */
export class SessionRejected extends EcovacsError {}
