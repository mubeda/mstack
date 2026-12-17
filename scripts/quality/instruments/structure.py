def overlap(a,b):
 x=set(a[2]);y=set(b[2])
 return a[1]==b[1] or 5*len(x&y)>=4*len(x|y)
