const store = require('../../utils/store');

const KIND = {
  person: { label: '人物', cls: 'tag-blue' },
  place: { label: '地点', cls: 'tag-green' },
  prefer: { label: '偏好', cls: 'tag-purple' },
};

Page({
  data: {
    filters: [
      { key: 'all', label: '全部' },
      { key: 'person', label: '人物' },
      { key: 'place', label: '地点' },
      { key: 'prefer', label: '偏好' },
    ],
    activeFilter: 'all',
    all: [],
    items: [],
  },

  onLoad() { this.load(); },
  onShow() { this.load(); },

  load() {
    const self = this;
    store.listMemory().then(function (rows) {
      const all = (rows || []).map(function (m) {
        const k = KIND[m.kind] || KIND.person;
        return {
          id: m.id, name: m.name, detail: m.detail, refs: m.refs || 0,
          kindLabel: k.label, kindClass: k.cls, demo: !!m.demo,
        };
      });
      self.setData({ all: all }, function () { self.applyFilter(); });
    });
  },

  switchFilter(e) {
    this.setData({ activeFilter: e.currentTarget.dataset.key });
    this.applyFilter();
  },

  applyFilter() {
    const key = this.data.activeFilter;
    const items = key === 'all'
      ? this.data.all
      : this.data.all.filter(function (m) {
          const origin = m.kindClass;
          return (key === 'person' && origin === 'tag-blue') ||
                 (key === 'place' && origin === 'tag-green') ||
                 (key === 'prefer' && origin === 'tag-purple');
        });
    this.setData({ items: items });
  },
});
