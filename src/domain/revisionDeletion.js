/** Separates a committed repository deletion from follow-up UI work. */
export async function deleteRevisionAndRefresh(deleteRevision, refreshAfterCommit) {
  const result = await deleteRevision()
  try {
    await refreshAfterCommit(result)
    return { result, refreshError: null }
  } catch (refreshError) {
    return { result, refreshError }
  }
}
