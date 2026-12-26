-- @node
// @node runs on the Fox server: a cell in the browser cannot call other sites.
const res = await fetch('https://httpbin.org/get');
const json = await res.json();
return [{
  status: res.status,
  url: json.url ?? '',
  origin: json.origin ?? '',
}];
-- @end
