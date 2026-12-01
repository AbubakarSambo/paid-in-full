import { CreateClientErrorDto } from './dto/create-client-error.dto';

/** Invoice and mandate links, and ?token= style parameters, grant access: they must never be stored. */
export function scrubSecrets(text: string) {
  return text
    .replace(/(\/(?:i|m)\/)[A-Za-z0-9_\-.~%]{8,}/g, '$1[hidden]')
    .replace(/([?&#](?:token|verify|code|access_token|id_token)=)[^&#\s"')]+/gi, '$1[hidden]');
}

const clean = (value: string | undefined, max: number) => (value ? scrubSecrets(value).slice(0, max) : undefined);

/** Turns a browser report into the row to save. Page addresses lose their query and fragment altogether. */
export function toClientErrorRecord(dto: CreateClientErrorDto, requestUserAgent?: string) {
  const componentStack = clean(dto.componentStack, 8000);
  return {
    message: clean(dto.message, 2000) ?? 'Unknown error',
    stack: clean(dto.stack, 20000),
    url: clean(dto.url?.split(/[?#]/)[0], 2000),
    userAgent: (dto.userAgent || requestUserAgent)?.slice(0, 500),
    source: (dto.type || (componentStack ? 'react' : 'window')).slice(0, 200),
    ...(componentStack && { metadata: { componentStack } }),
  };
}
