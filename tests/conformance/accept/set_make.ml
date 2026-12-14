module IntSet = Set.Make (Int)
let s = IntSet.add 3 (IntSet.add 1 (IntSet.add 3 IntSet.empty))
let () = print_int (IntSet.cardinal s); print_newline ()
let () = print_endline (string_of_bool (IntSet.mem 1 s))
