// The loader and the consumer are separate modules. Missing and false differ.
export function loadSettings([project, user, site = true], fault) {
  return { project, user: fault === 'P3' ? user || null : user, site };
}
