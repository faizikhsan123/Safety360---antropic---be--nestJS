import { HttpException, ValidationError } from '@nestjs/common';

type Errors = Record<string, string[]>;

const attribute = (property: string): string => property.replace(/_/g, ' ');

/** Laravel wording for the rules we use; falls back to the class-validator message. */
function laravelMessage(property: string, constraint: string, fallback: string, context?: Record<string, unknown>): string {
  const attr = attribute(property);
  switch (constraint) {
    case 'isNotEmpty':
    case 'isDefined':
      return `The ${attr} field is required.`;
    case 'isString':
      return `The ${attr} field must be a string.`;
    case 'isEmail':
      return `The ${attr} field must be a valid email address.`;
    case 'maxLength':
      return `The ${attr} field must not be greater than ${String(context?.max)} characters.`;
    case 'minLength':
      return `The ${attr} field must be at least ${String(context?.min)} characters.`;
    case 'isBoolean':
      return `The ${attr} field must be true or false.`;
    case 'isInt':
      return `The ${attr} field must be an integer.`;
    default:
      return fallback;
  }
}

function collect(errors: ValidationError[], prefix: string, out: Errors): void {
  for (const error of errors) {
    const path = prefix === '' ? error.property : `${prefix}.${error.property}`; // dotted nested keys, like Laravel
    if (error.constraints) {
      const names = Object.keys(error.constraints);
      // A missing value only reports "required" (other rules are skipped for absent values in Laravel).
      const effective = names.includes('isNotEmpty') ? ['isNotEmpty'] : names.includes('isDefined') ? ['isDefined'] : names;
      out[path] = effective.map((name) =>
        laravelMessage(error.property, name, error.constraints![name], error.contexts?.[name] as Record<string, unknown>),
      );
    }
    if (error.children?.length) collect(error.children, path, out);
  }
}

/** Laravel ValidationException::summarize: first message, plus "(and N more error[s])". */
export function summarize(errors: Errors): string {
  const messages = Object.values(errors).flat();
  const first = messages[0] ?? 'The given data was invalid.';
  const more = messages.length - 1;
  if (more <= 0) return first;
  return `${first} (and ${more} more ${more === 1 ? 'error' : 'errors'})`;
}

/** Builds the Laravel-shaped 422 body `{message, errors:{field:[msgs]}}`. */
export function validationException(errors: Errors): HttpException {
  return new HttpException({ message: summarize(errors), errors }, 422);
}

export const validationExceptionFactory = (errors: ValidationError[]): HttpException => {
  const out: Errors = {};
  collect(errors, '', out);
  return validationException(out);
};
