let b = Buffer.create 8
let () = Buffer.add_string b "hi"; Buffer.add_char b '!'
let () = print_endline (Buffer.contents b)
let q = Queue.create ()
let () = Queue.push 1 q; Queue.push 2 q
let () = print_int (Queue.pop q); print_int (Queue.length q); print_newline ()
