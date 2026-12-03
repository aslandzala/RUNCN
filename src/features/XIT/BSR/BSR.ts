import BSR from './BSR.vue';

xit.add({
  command: 'BSR',
  name: '基地就近分组',
  description: '按互相跳数把基地聚成适合同一条航线的组合，可一键写进 BSN 的分组标签。',
  component: () => BSR,
  bufferSize: [520, 460],
});
