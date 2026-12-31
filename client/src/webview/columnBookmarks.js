// The bookmark button in an Inspector column's header, shared by the Basic and Enhanced
// Inspectors: an outline offers to bookmark the column's object, a filled one says it is
// bookmarked and offers removal. The host says which objects are bookmarked; a click asks it
// to toggle, so the page never decides the state itself.
(function () {
  function create(opts) {
    var icons = opts.icons || { outline: '', filled: '' };
    // The OOPs (as strings) of the session's bookmarked objects, as the host last said.
    var bookmarked = new Set();

    function render(col) {
      var on = bookmarked.has(String(col.oop));
      col.el.bookmark.classList.toggle('on', on);
      col.el.bookmark.title = on ? 'Remove Bookmark' : 'Bookmark';
      col.el.bookmark.innerHTML = on ? icons.filled : icons.outline;
    }

    return {
      markup: '<span class="col-bookmark"></span>',
      render: render,
      setBookmarked: function (oops, columns) {
        bookmarked = new Set(oops);
        columns.forEach(render);
      },
      toggle: function (col) {
        opts.post({ command: 'toggleBookmark', oop: col.oop, label: col.label || col.className });
      },
    };
  }

  var root = typeof globalThis !== 'undefined' ? globalThis : window;
  root.ColumnBookmarks = { create: create };
})();
